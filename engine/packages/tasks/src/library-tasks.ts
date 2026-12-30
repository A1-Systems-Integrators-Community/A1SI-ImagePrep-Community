// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The library's background tasks: `processing.generate_thumbnails` (queued by every upload) and the daily purge
// (`images.purge_deleted_images`, `images.purge_organization_deleted_images`). Rows are loaded and written within the task's organization; the pixels are decoded by a `pipeline`
// worker, never by the host.
import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { z } from 'zod';
import type { JobsApi, TaskContext } from '@imageprep/contract';
import { toDbDate, type Db } from '@imageprep/db';
import {
  bodyUuid,
  DEFAULT_LIMITS,
  expiredOrganizations,
  kindOf,
  purgeDeleted,
  uuidOut,
  type LibraryContext,
} from '@imageprep/library-api';
import { THUMBNAIL_SIZES } from '@imageprep/pixels';
import { ProcError } from '@imageprep/procs';
import type { LibraryFiles } from '@imageprep/storage';
import { NOT_DECODED, type ThumbnailsPayload } from './pipeline-worker.js';
import { failureText } from './image-run.js';
import type { Decoded, ImagePart } from './modules.js';
import { INPUT_NAME, outputCapBytes } from './worker-calls.js';

export const THUMBNAILS_TASK = {
  name: 'processing.generate_thumbnails',
  queue: 'quick',
  maxRetries: 3,
  softTimeLimitSeconds: 30,
  timeLimitSeconds: 45,
} as const;
export const PURGE_TASK = { name: 'images.purge_deleted_images', queue: 'quick' } as const;
export const PURGE_ORG_TASK = {
  name: 'images.purge_organization_deleted_images',
  queue: 'quick',
  maintenance: true,
} as const;

const answerSchema = z
  .object({
    thumbnails: z
      .array(
        z
          .object({
            size: z.number().int(),
            width: z.number().int().positive().max(1000),
            height: z.number().int().positive().max(1000),
            file: z.string().max(64),
          })
          .strict(),
      )
      .max(8),
  })
  .strict();

const isIoError = (error: unknown): boolean =>
  typeof (error as { code?: unknown } | null)?.code === 'string' &&
  /^E[A-Z0-9]+$/.test((error as { code: string }).code);

export interface LibraryTaskDeps {
  db: Db;
  files: LibraryFiles;
  /** The data folder's temp root (`workerTempRoot`): where a module's child makes its folder. */
  tempRoot: string;
  /** The library context `purgeDeleted` takes, built once the app's deps exist. */
  libraryContext: () => LibraryContext;
  /** The modules' parts. */
  parts?: readonly ImagePart[];
  now?: () => Date;
}

const failed = (error: string) => ({ status: 'failed' as const, error });

/** The thumbnails of a stored file in a worker; returns each size's bytes and dimensions. */
async function thumbnailsIn(
  ctx: TaskContext,
  payload: ThumbnailsPayload,
  input: { source: string } | { data: Uint8Array },
  maxBytes: number,
): Promise<{ size: number; width: number; height: number; bytes: Buffer }[]> {
  const read = new Map<string, Buffer>();
  const raw = await ctx.runIn('pipeline', payload, {
    inputs: [{ name: INPUT_NAME, maxBytes, ...input }],
    collect: async (file) => {
      // the names are fixed (`thumb-<size>.webp`); a worker can write a file of any length, so size first
      for (const size of THUMBNAIL_SIZES) {
        const path = file(`thumb-${size}.webp`);
        const info = await stat(path).catch(() => null);
        if (!info) continue;
        if (!info.isFile() || info.size > outputCapBytes()) {
          throw new Error('the worker wrote a thumbnail over its limit');
        }
        read.set(`thumb-${size}.webp`, await readFile(path));
      }
    },
  });
  const answer = answerSchema.parse(raw);
  return answer.thumbnails.map((t) => {
    const bytes = read.get(`thumb-${t.size}.webp`);
    if (!bytes || t.file !== `thumb-${t.size}.webp`) throw new Error('a thumbnail was not written');
    return { size: t.size, width: t.width, height: t.height, bytes };
  });
}

export function registerLibraryTasks(jobs: JobsApi, deps: LibraryTaskDeps): void {
  const { db, files } = deps;
  const now = deps.now ?? (() => new Date());
  const parts = deps.parts ?? [];
  const sources = parts.flatMap((part) => (part.source ? [part.source] : []));

  jobs.defineTask<[string, string], unknown>(
    { ...THUMBNAILS_TASK, retryOn: isIoError },
    async ([imageArg, orgArg], ctx) => {
      const org = Number(orgArg);
      const id = bodyUuid(imageArg);
      const image =
        id === null || !Number.isSafeInteger(org) || org <= 0
          ? undefined
          : await db
              .selectFrom('images_image')
              .selectAll()
              .where('id', '=', id)
              .where('organization_id', '=', org)
              .where('is_deleted', '=', 0)
              .executeTakeFirst();
      if (!image) {
        ctx.log('Image not found for thumbnail generation');
        return failed('Image not found');
      }
      const reader = parts.find((part) => part.source && kindOf([part.source], image.file));
      const maxBytes = reader?.source?.maxFileSize ?? DEFAULT_LIMITS.maxFileSize;
      let made: Awaited<ReturnType<typeof thumbnailsIn>>;
      try {
        if (reader?.source) {
          const { id: by, source } = reader;
          const space = 'srgb';
          const look = (quick: 'first' | 'again') =>
            source.decode(files.path(image.file), {
              options: {},
              space,
              tempRoot: deps.tempRoot,
              signal: ctx.signal,
              maxFileBytes: maxBytes,
              quick,
            });
          const cut = ({ data, info }: Decoded) =>
            thumbnailsIn(
              ctx,
              { op: 'thumbnails', input: INPUT_NAME, decoded: { by, info, space } },
              { data },
              maxBytes,
            );
          let decoded = await look('first');
          try {
            made = await cut(decoded);
          } catch (error) {
            if (!(error instanceof ProcError) || error.code !== NOT_DECODED) throw error;
            decoded = await look('again');
            made = await cut(decoded);
          }
          // The upload had no reader for such a file: its size and EXIF are filled in from here
          const filled: { width?: number; height?: number; exif_data?: string } = {};
          if (decoded.size && (image.width === null || image.height === null)) {
            [filled.width, filled.height] = decoded.size;
          }
          const stored = parseExif(image.exif_data);
          if (decoded.exifData && Object.keys(stored).length === 0) {
            filled.exif_data = JSON.stringify(decoded.exifData);
          }
          if (Object.keys(filled).length > 0) {
            await db
              .updateTable('images_image')
              .set(filled)
              .where('id', '=', image.id)
              .where('organization_id', '=', org)
              .execute();
          }
        } else {
          made = await thumbnailsIn(
            ctx,
            { op: 'thumbnails', input: INPUT_NAME, maxFileBytes: maxBytes },
            { source: files.path(image.file) },
            maxBytes,
          );
        }
      } catch (error) {
        // a worker killed for time or memory, a cancel or a stop is the task's outcome
        if (error instanceof ProcError && error.kind !== 'failed') throw error;
        if (ctx.signal.aborted) throw error;
        if (isIoError(error)) throw error;
        ctx.log(`Failed to make thumbnails (${error instanceof Error ? error.name : 'error'})`);
        return failed(failureText(error, [files.root, deps.tempRoot], sources));
      }

      const created: string[] = [];
      for (const thumb of made) {
        try {
          const outputId = randomUUID().replaceAll('-', '');
          const key = `${image.organization_id}/outputs/${uuidOut(image.id)}/thumb_${thumb.size}_${uuidOut(outputId)}.webp`;
          await files.put(key, thumb.bytes);
          await db
            .insertInto('images_outputimage')
            .values({
              id: outputId,
              kind: 'thumbnail',
              file: key,
              preset_label: `thumbnail_${thumb.size}`,
              format: 'webp',
              width: thumb.width,
              height: thumb.height,
              file_size: thumb.bytes.length,
              quality: 80,
              ai_detection_score: null,
              ai_detection_engine: '',
              ai_score_details: '[]',
              quality_metrics: '{}',
              exif_data: '{}',
              created_at: toDbDate(now()),
              job_id: null,
              source_id: image.id,
            })
            .execute();
          created.push(uuidOut(outputId));
        } catch {
          ctx.log(`Failed to store a ${thumb.size}px thumbnail`);
        }
      }
      return { status: 'success' as const, thumbnails: created };
    },
  );

  jobs.defineTask<[], unknown>(PURGE_TASK, async (_args, ctx) => {
    const lib = deps.libraryContext();
    const organizations = await expiredOrganizations(lib, now());
    for (const org of organizations) await jobs.enqueue(PURGE_ORG_TASK.name, [org]);
    ctx.log(`Retention: ${organizations.length} organizations queued`);
    return { organizations };
  });

  // Two of these for one organization are harmless: the queue's `quick` queue has one slot, so they run one after the
  // other, and `purgeDeleted` deletes only rows past the window, files first and rows second, so the second finds
  // what the first left (or nothing). A self-requeue after the daily one therefore needs no dedupe.
  jobs.defineTask<[number], unknown>(PURGE_ORG_TASK, async ([org], ctx) => {
    if (!Number.isSafeInteger(org) || org <= 0) return failed('Bad organization');
    const result = await purgeDeleted(deps.libraryContext(), org, { now: now() });
    // each run deletes at least one chunk, so it always ends
    if (!result.done) await jobs.enqueue(PURGE_ORG_TASK.name, [org], { countdownSeconds: 5 });
    ctx.log(
      `Retention: organization ${org}: ${result.images} images, ${result.outputs} outputs, ` +
        Object.entries(result.more)
          .map(([name, count]) => `${count} ${name}, `)
          .join('') +
        `${result.objects} files deleted; ${result.held} rows held${result.done ? '' : '; more queued'}`,
    );
    return result;
  });
}

function parseExif(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text || '{}');
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
