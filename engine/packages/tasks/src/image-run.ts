// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `processing.process_batch`, `processing.process_single_image` and `processing.batch_complete`.
//
// The body runs in the host and does no pixel work: the file is staged for a `pipeline` worker (`processInWorker`; a type it
// has no decoder for goes through a module's child first), the upscale runs in its own child between the two halves of a
// split job, and what comes back is stored here, every row loaded and written within the job's organization.
// **A `ProcError` that is not an ordinary failure goes through**: a worker killed for memory or time is the task's
// crash (jobs, "the supervisor"), whatever the body would have done with it.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import type { TaskBody, TaskContext, TaskDefinition } from '@imageprep/contract';
import { TaskCancelled as QueueCancelled, type Jobs } from '@imageprep/jobs';
import { toDbDate, tx, type Db } from '@imageprep/db';
import { bodyUuid, DEFAULT_LIMITS, kindOf, liveBatchImages, uuidOut } from '@imageprep/library-api';
import {
  composePipeline,
  contractSpace,
  getLimits,
  jobColourSpace,
  makeRaster,
  ORIENTATION_TRANSFORMS,
  plannedSize,
  StepError,
  type Options,
} from '@imageprep/pixels';
import { ProcError, awake } from '@imageprep/procs';
import { ENGINE_NAME } from '@imageprep/scoring';
import type { LibraryFiles } from '@imageprep/storage';
import { ImageProgress, runUpscale, TaskCancelled, upscaleMemoryBytes } from '@imageprep/upscale';
import { processInWorker, scoreInWorker, type ProcessAnswer } from './worker-calls.js';
import type { ImagePart, SourceKind } from './modules.js';
import type { UpscaleSupport } from './upscale-tasks.js';

export const PROCESS_BATCH_TASK = { name: 'processing.process_batch', queue: 'pipeline' } as const;
export const PROCESS_SINGLE_TASK = {
  name: 'processing.process_single_image',
  queue: 'pipeline',
  maxRetries: 3,
  retryDelaySeconds: 10,
  softTimeLimitSeconds: 90,
  timeLimitSeconds: 120,
} as const;
/** Seconds of soft limit a megapixel of the largest image gets. */
export const SOFT_SECONDS_PER_MEGAPIXEL = 18;

/**
 * The limits of one `process_single_image` of a job whose largest image (before or after resize and upscale) is
 * `pixels`: 90/120 s up to 5 MP, then 18 s a megapixel (900 s at 50 MP). A fixed 90/120 s would fail a 50 MP job
 * with many steps (`accepted.json` A-J09). An upscale adds the model's own time
 * (`upscale`, `taskLimits`). The hard limit is 30 s past the soft one.
 */
export function imageTaskLimits(
  pixels: number,
  upscale?: readonly [number, number],
): { soft: number; hard: number } {
  const base = PROCESS_SINGLE_TASK.softTimeLimitSeconds;
  const scaled = Math.max(base, Math.ceil(pixels / 1e6) * SOFT_SECONDS_PER_MEGAPIXEL);
  const soft = upscale ? upscale[0] + (scaled - base) : scaled;
  return { soft, hard: soft + (PROCESS_SINGLE_TASK.timeLimitSeconds - base) };
}

export const BATCH_COMPLETE_TASK = {
  name: 'processing.batch_complete',
  queue: 'pipeline',
} as const;

export const FAILURE_MESSAGES: Readonly<Record<string, string>> = {
  cancelled: 'Cancelled.',
  error: 'Processing failed unexpectedly.',
  timeout: 'Processing took longer than its time limit.',
  memory: 'Processing needed more memory than is allowed.',
  crashed: 'The processing worker stopped unexpectedly.',
};

/** The stored extension of each content type a worker may answer with (`processAnswer` validates the type). */
const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/tiff': 'tiff',
};

export interface ImageResult {
  status: 'success' | 'failed' | 'skipped';
  image_id: string;
  output_id?: string;
  error?: string;
}

export interface ImageRunDeps {
  db: Db;
  files: LibraryFiles;
  upscale: UpscaleSupport;
  /** The data folder's temp root: where the children the host starts make their folders. */
  tempRoot: string;
  /** The pipeline queue's slots (the NLM threads share the cores with them). */
  pipelineSlots: number;
  /** The modules' parts. */
  parts?: readonly ImagePart[];
  log: (line: string) => void;
}

const noOutcome = (id: string, status: ImageResult['status'], error?: string): ImageResult => ({
  status,
  image_id: id,
  ...(error ? { error } : {}),
});

/** A worker's or a step's message as a person may read it: no control characters, at most 500 characters. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
export const cleanMessage = (text: string, roots: readonly string[] = []): string => {
  let out = text;
  // defence in depth: the app's folders (the data folder holds the user's name) never reach a stored message
  for (const root of roots) if (root.length > 3) out = out.split(root).join('<data>');
  return out.replace(CONTROL, ' ').trim().slice(0, 500);
};

/**
 * The text an image's failure shows: only a refusal this code wrote. A worker's error reaches here as a
 * `ProcError` of kind `failed`; its text is trusted only when the worker sent a refusal `code` (`pipelineHandler` gives
 * every `StepError` one), because a library's own message (sharp, a file system error) carries paths. Anything else is
 * the fixed text.
 */
export function failureText(
  error: unknown,
  roots: readonly string[] = [],
  sources: readonly SourceKind[] = [],
): string {
  const generic = FAILURE_MESSAGES.error!;
  const refusal =
    error instanceof ChildFailure ||
    sources.some((source) => source.isRefusal(error)) ||
    error instanceof StepError ||
    (error instanceof ProcError && error.kind === 'failed' && error.code !== undefined);
  if (!refusal) return generic;
  return cleanMessage((error as Error).message, roots) || generic;
}

const orgOf = (value: unknown): number | null => {
  const n = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

const parseObject = (text: string | null | undefined): Record<string, unknown> => {
  try {
    const value: unknown = JSON.parse(text ?? '{}');
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

/** What a snapshot may not hold, checked before a worker starts (the job validator allows none of it). */
export function refuseOptions(config: Options): string | null {
  for (const [key, value] of Object.entries(config)) {
    if (typeof value === 'number' && !Number.isFinite(value))
      return `The option ${key} is not a finite number.`;
  }
  return null;
}

/** A failure of a child the body itself started (the upscale): the image fails with a fixed text; the queue never saw it. */
export class ChildFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChildFailure';
  }
}

/** An error from a child this body started, as the image's failure: a deadline or the memory cap are not "unexpected". */
export function childFailure(error: unknown): unknown {
  if (!(error instanceof ProcError) || error.kind === 'aborted') return error;
  if (error.kind === 'deadline' || error.kind === 'budget') {
    return new ChildFailure(FAILURE_MESSAGES.timeout!);
  }
  if (error.kind === 'memory') return new ChildFailure(FAILURE_MESSAGES.memory!);
  if (error.kind === 'failed') return new ChildFailure(FAILURE_MESSAGES.error!);
  return new ChildFailure(FAILURE_MESSAGES.crashed!);
}

export function createImageRun(deps: ImageRunDeps) {
  const { db, files } = deps;
  const parts = deps.parts ?? [];
  const plans = parts.flatMap((part) => (part.plan ? [part.plan] : []));
  const sources = parts.flatMap((part) => (part.source ? [part.source] : []));
  const roots = [files.root, deps.tempRoot, path.dirname(deps.tempRoot)];

  async function loadJob(jobId: string, org: number) {
    const id = bodyUuid(jobId);
    if (id === null) return null;
    return (
      (await db
        .selectFrom('processing_processingjob')
        .selectAll()
        .where('id', '=', id)
        .where('organization_id', '=', org)
        .executeTakeFirst()) ?? null
    );
  }

  /** `_record_failure`: one write transaction, so two workers can't both append to the list and lose an entry. */
  async function recordFailure(jobId: string, org: number, imageId: string, error: string) {
    const id = bodyUuid(jobId);
    if (id === null) return;
    await tx(db, async (trx) => {
      const row = await trx
        .selectFrom('processing_processingjob')
        .select(['error_summary', 'failed_images'])
        .where('id', '=', id)
        .where('organization_id', '=', org)
        .executeTakeFirst();
      if (!row) return;
      let summary: unknown[] = [];
      try {
        const parsed: unknown = JSON.parse(row.error_summary || '[]');
        if (Array.isArray(parsed)) summary = parsed;
      } catch {
        // an unreadable summary starts again
      }
      summary.push({ image_id: imageId, error });
      await trx
        .updateTable('processing_processingjob')
        .set({ failed_images: row.failed_images + 1, error_summary: JSON.stringify(summary) })
        .where('id', '=', id)
        .where('organization_id', '=', org)
        .execute();
    });
  }

  /** A cancelled image leaves no trace but one history row: the half-run's rows and any output are removed. */
  async function discardCancelled(jobId: string, org: number, imageId: string, stepName: string) {
    const jid = bodyUuid(jobId);
    const iid = bodyUuid(imageId);
    if (jid === null || iid === null) return;
    const image = await db
      .selectFrom('images_image')
      .select('id')
      .where('id', '=', iid)
      .where('organization_id', '=', org)
      .executeTakeFirst();
    if (!image) return;
    const doomed = await tx(db, async (trx) => {
      const outputs = await trx
        .selectFrom('images_outputimage')
        .select(['id', 'file'])
        .where('job_id', '=', jid)
        .where('source_id', '=', iid)
        .where('kind', '=', 'variant')
        .execute();
      await trx
        .deleteFrom('processing_processinghistory')
        .where('job_id', '=', jid)
        .where('image_id', '=', iid)
        .execute();
      for (const o of outputs) {
        await trx.deleteFrom('images_outputimage').where('id', '=', o.id).execute();
      }
      await trx
        .insertInto('processing_processinghistory')
        .values({
          id: randomUUID().replaceAll('-', ''),
          operation: 'cancelled',
          parameters: JSON.stringify(stepName ? { during: stepName } : {}),
          status: 'skipped',
          error_message: 'Cancelled by the user.',
          duration_ms: null,
          created_at: toDbDate(new Date()),
          image_id: iid,
          output_id: null,
          job_id: jid,
        })
        .execute();
      return outputs.map((o) => o.file);
    });
    for (const key of doomed) await files.delete(key).catch(() => undefined);
  }

  /** The source's SHA-256: the upload recorded it, else it is read in chunks (the pipeline's seed when the worker is not given
   *  the file). */
  async function seedOf(row: { content_hash: string; file: string }): Promise<string> {
    if (/^[0-9a-f]{64}$/.test(row.content_hash)) return row.content_hash;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(files.path(row.file))) hash.update(chunk as Buffer);
    return hash.digest('hex');
  }

  async function processSingle(
    [jobArg, imageArg, orgArg]: [string, string, string],
    ctx: TaskContext,
  ): Promise<ImageResult> {
    const org = orgOf(orgArg);
    const job = org === null ? null : await loadJob(jobArg, org);
    if (job === null || org === null) {
      ctx.log(`Job not found while processing an image`);
      return noOutcome(imageArg, 'failed', 'Job not found');
    }
    if (job.status === 'cancelled') return noOutcome(imageArg, 'skipped', 'Job cancelled');
    const imageId = bodyUuid(imageArg);
    const image =
      imageId === null
        ? undefined
        : await db
            .selectFrom('images_image')
            .selectAll()
            .where('id', '=', imageId)
            .where('is_deleted', '=', 0)
            .where('organization_id', '=', job.organization_id)
            .executeTakeFirst();
    if (!image || imageId === null) {
      await recordFailure(jobArg, org, imageArg, 'Image not found or deleted');
      return noOutcome(imageArg, 'failed', 'Image not found');
    }
    const done = await db
      .selectFrom('images_outputimage')
      .select('id')
      .where('job_id', '=', job.id)
      .where('source_id', '=', image.id)
      .where('kind', '=', 'variant')
      .executeTakeFirst();
    if (done) return { status: 'success', image_id: imageArg, output_id: uuidOut(done.id) };
    await db
      .deleteFrom('processing_processinghistory')
      .where('image_id', '=', image.id)
      .where('job_id', '=', job.id)
      .where('output_id', 'is', null)
      .execute();

    const config = parseObject(job.options_snapshot) as Options;
    let stepName = '';
    const started = awake.now();
    let cancelled: TaskCancelled | null = null;
    const abort = new AbortController();
    ctx.signal.addEventListener('abort', () => abort.abort(ctx.signal.reason), { once: true });
    try {
      const refusal = refuseOptions(config);
      if (refusal) throw new StepError(refusal);
      const space = jobColourSpace(config);
      const reader = parts.find((part) => part.source && kindOf([part.source], image.file));
      const maxBytes = reader?.source?.maxFileSize ?? DEFAULT_LIMITS.maxFileSize;
      const organizationId = String(image.organization_id);
      const handed = Object.fromEntries(
        parts.flatMap((part) => (part.handOver ? [[part.id, part.handOver(config, image)]] : [])),
      );

      const names = composePipeline(config, plans).map((s) => s.name);
      const upscaleAt = names.indexOf('upscale');
      const split = upscaleAt >= 0 && deps.upscale.available;
      const progress = new ImageProgress(names, {
        write: async (stage, value, eta) => {
          try {
            const r = await db
              .updateTable('processing_processingjob')
              .set({ stage, image_progress: value, image_eta_seconds: eta })
              .where('id', '=', job.id)
              .where('organization_id', '=', org)
              .where('status', '!=', 'cancelled')
              .executeTakeFirst();
            return Number(r.numUpdatedRows) > 0;
          } catch {
            return false;
          }
        },
        isCancelled: async () => {
          try {
            const r = await db
              .selectFrom('processing_processingjob')
              .select('status')
              .where('id', '=', job.id)
              .where('organization_id', '=', org)
              .executeTakeFirst();
            return r?.status === 'cancelled';
          } catch {
            return false;
          }
        },
      });

      // A step starts (the worker says its place in the whole list): name it on the job, in order, and check for a cancel
      let begun = -1;
      let chain: Promise<void> = Promise.resolve();
      const beginUpTo = (k: number) => {
        chain = chain
          .then(async () => {
            // (once cancelled no later step begins: the history says which one was running)
            while (!cancelled && begun < k && begun < names.length - 1) {
              begun += 1;
              stepName = names[begun]!;
              await progress.begin(stepName);
            }
          })
          .catch((error: unknown) => {
            if (error instanceof TaskCancelled) {
              cancelled = error;
              abort.abort(error);
            }
          });
        return chain;
      };
      const onProgress = (fraction: number) => void beginUpTo(Math.round(fraction * names.length));
      const settle = async () => {
        await chain;
        if (cancelled) throw cancelled;
      };

      const base = {
        options: config,
        steps: names,
        organizationId,
        maxFileBytes: maxBytes,
        pipelineWorkers: deps.pipelineSlots,
        handed,
        onProgress,
        signal: abort.signal,
      };

      let decodedFields: Partial<Parameters<typeof processInWorker>[1]> = {};
      if (reader?.source) {
        const decoded = await reader.source.decode(files.path(image.file), {
          options: config,
          space,
          tempRoot: deps.tempRoot,
          signal: abort.signal,
          maxFileBytes: maxBytes,
        });
        decodedFields = {
          decoded: {
            data: decoded.data,
            meta: { by: reader.id, info: decoded.info, space },
          },
          seedKey: await seedOf(image),
        };
      }
      const request = (extra: Partial<Parameters<typeof processInWorker>[1]>) => ({
        ...base,
        source: files.path(image.file),
        ...decodedFields,
        ...extra,
      });

      let answer: ProcessAnswer;
      let output: Buffer;
      let head: ProcessAnswer | null = null;
      let upscaleRow: ProcessAnswer['history'][number] | null = null;
      if (!split) {
        ({ answer, output } = await processInWorker(ctx, request({}) as never));
      } else {
        let files2: { raster: Buffer; original: Buffer | null } | null = null;
        ({ answer: head } = await processInWorker(
          ctx,
          request({ phase: 'head', onHandoff: (f: typeof files2) => void (files2 = f) }) as never,
        ));
        await settle();
        const meta = head.raster!;
        // the steps before the upscale are named, then the upscale, in the host's own child
        await beginUpTo(upscaleAt);
        await settle();
        const scale = Number(config['upscale_scale']);
        const cfg = deps.upscale.config();
        const [soft] = deps.upscale.limits();
        const raster = makeRaster(
          meta.width,
          meta.height,
          meta.channels,
          contractSpace(space),
          new Uint8Array(files2!.raster.buffer, files2!.raster.byteOffset, files2!.raster.length),
        );
        const t0 = awake.now();
        const outcome = await runUpscale(
          raster,
          scale,
          {
            ...cfg,
            deadlineMs: Math.max(1000, soft * 1000 - (awake.now() - started)),
            memoryBytes: upscaleMemoryBytes(
              meta.width,
              meta.height,
              scale,
              meta.channels,
              // No accelerator means the CPU session, which needs its memory too (a `null` here budgeted none: every upscale
              // on a machine without CoreML or DirectML was killed at once for memory, found by the proof suite, U01).
              cfg.accelerator ?? 'cpu',
            ),
          },
          {
            signal: abort.signal,
            onTile: (done, total) => progress.tile(done, total),
            log: ctx.log,
          },
        ).catch((error: unknown) => {
          // `runUpscale` says `TaskCancelled` for any abort of its signal. A quit or the soft limit is not the user's cancel:
          // its own reason goes on, so the queue puts the task back or records the timeout.
          const reason: unknown = ctx.signal.reason;
          if (ctx.signal.aborted && !(reason instanceof QueueCancelled)) throw reason;
          throw childFailure(error);
        });
        if (outcome.observedSecondsPerTile !== null)
          deps.upscale.observe(outcome.observedSecondsPerTile);
        upscaleRow = {
          operation: 'upscale',
          category: 'resize',
          parameters: { scale, ...outcome.params },
          durationMs: Math.round(awake.now() - t0),
        };
        const out = outcome.raster;
        ({ answer, output } = await processInWorker(
          ctx,
          request({
            phase: 'tail',
            seedKey: head.seedKey,
            skip: head.skip,
            tail: {
              raster: out.data as Uint8Array,
              meta: { width: out.width, height: out.height, channels: out.channels as 3 | 4 },
              ...(files2!.original && head.original
                ? { original: { data: files2!.original, meta: head.original } }
                : {}),
            },
          }) as never,
        ));
        void (files2 = null);
      }
      await settle();
      await progress.checkCancelled(); // nothing is stored for a cancelled job

      // ---- store -------------------------------------------------------------------------------------------
      const first = head ?? answer;
      const rows: ProcessAnswer['history'] = [];
      if (first.decodeRow) rows.push({ ...first.decodeRow, category: '', durationMs: 0 });
      if (first.change) {
        rows.push({
          operation: 'input_mode_convert',
          category: '',
          parameters: first.change,
          durationMs: 0,
        });
      }
      if (first.recordOrientation && first.orientation in ORIENTATION_TRANSFORMS) {
        rows.push({
          operation: 'exif_orientation',
          category: '',
          parameters: {
            orientation_from: first.orientation,
            applied: ORIENTATION_TRANSFORMS[first.orientation],
          },
          durationMs: 0,
        });
      }
      // a large output is scored in a worker of its own, best effort as the pipeline worker's own scoring is
      if (answer.scoreApart) {
        try {
          // bestEffort: a scorer killed for memory or time must not fail a job whose output exists
          answer.score = await scoreInWorker(
            (kind, payload, limits) => ctx.runIn(kind, payload, { ...limits, bestEffort: true }),
            output,
          );
        } catch (error) {
          if (ctx.signal.aborted) throw error;
          ctx.log('Could not score the output');
        }
        await settle();
      }

      rows.push(
        ...(head ? head.history : []),
        ...(upscaleRow ? [upscaleRow] : []),
        ...answer.history,
      );

      const outputId = randomUUID().replaceAll('-', '');
      const format = String(config['output_format'] ?? 'jpeg');
      const ext = EXTENSIONS[answer.contentType] ?? 'bin';
      const key = `${image.organization_id}/outputs/${uuidOut(image.id)}/${uuidOut(outputId)}.${ext}`;
      await files.put(key, output);
      try {
        const now = toDbDate(new Date());
        const quality =
          answer.qualityUsed ?? (config['quality'] as number | null | undefined) ?? 90;
        await tx(db, async (trx) => {
          const counted = await trx
            .updateTable('processing_processingjob')
            .set((eb) => ({
              completed_images: eb('completed_images', '+', 1),
              stage: '',
              image_progress: 0,
              image_eta_seconds: null,
            }))
            .where('id', '=', job.id)
            .where('organization_id', '=', org)
            .where('status', '!=', 'cancelled')
            .executeTakeFirst();
          // a cancel that came after the last check: nothing of this image is kept (the catch discards it)
          if (!Number(counted.numUpdatedRows)) throw new TaskCancelled();
          await trx
            .insertInto('images_outputimage')
            .values({
              id: outputId,
              kind: 'variant',
              file: key,
              preset_label: String(config['preset_name'] ?? config['name'] ?? ''),
              format,
              width: answer.width,
              height: answer.height,
              file_size: answer.size,
              quality,
              ai_detection_score: answer.score?.score ?? null,
              ai_detection_engine: answer.score ? ENGINE_NAME : '',
              ai_score_details: JSON.stringify(answer.score?.tests ?? []),
              quality_metrics: JSON.stringify(answer.qualityMetrics ?? {}),
              exif_data: JSON.stringify(answer.exif),
              created_at: now,
              job_id: job.id,
              source_id: image.id,
            })
            .execute();
          for (const row of rows) {
            await trx
              .insertInto('processing_processinghistory')
              .values({
                id: randomUUID().replaceAll('-', ''),
                operation: row.operation,
                parameters: JSON.stringify(row.parameters),
                status: 'success',
                error_message: '',
                duration_ms: row.durationMs,
                created_at: now,
                image_id: image.id,
                output_id: outputId,
                job_id: job.id,
              })
              .execute();
          }
        });
      } catch (error) {
        await files.delete(key).catch(() => undefined);
        throw error;
      }
      return { status: 'success', image_id: imageArg, output_id: uuidOut(outputId) };
    } catch (error) {
      if (cancelled || error instanceof TaskCancelled) {
        await discardCancelled(jobArg, org, imageArg, stepName);
        return noOutcome(imageArg, 'skipped', 'Job cancelled');
      }
      // a worker killed for time or memory, a crash, a cancel or a stop is the task's outcome, not an image's failure
      if (error instanceof ProcError && error.kind !== 'failed') throw error;
      if (ctx.signal.aborted) throw error;
      ctx.log(`Failed to process an image (${error instanceof Error ? error.name : 'error'})`);
      const message = failureText(error, roots, sources);
      await recordFailure(jobArg, org, imageArg, message);
      return noOutcome(imageArg, 'failed', message);
    }
  }

  const imageNotProcessed: NonNullable<TaskDefinition['onFailure']> = async (reason, args) => {
    const [jobArg, imageArg, orgArg] = args as [string, string, string];
    const org = orgOf(orgArg);
    if (org === null) return noOutcome(String(imageArg), 'failed', FAILURE_MESSAGES[reason]);
    const job = await loadJob(String(jobArg), org);
    if (reason === 'cancelled') {
      if (job) await discardCancelled(String(jobArg), org, String(imageArg), '');
      return noOutcome(String(imageArg), 'skipped', 'Job cancelled');
    }
    const message = FAILURE_MESSAGES[reason] ?? FAILURE_MESSAGES.error!;
    if (job) await recordFailure(String(jobArg), org, String(imageArg), message);
    return noOutcome(String(imageArg), 'failed', message);
  };

  /**
   * The most pixels any of the job's images has or is planned to have. One a module decodes, or whose size is unknown, counts
   * as the pixel limit.
   */
  async function largestPixels(ids: string[], org: number, options: Options): Promise<number> {
    const most = getLimits().maxPixels;
    const wanted = ids.map((id) => bodyUuid(id)).filter((id): id is string => id !== null);
    let largest = 0;
    for (let at = 0; at < wanted.length; at += 400) {
      const rows = await db
        .selectFrom('images_image')
        .select(['file', 'width', 'height'])
        .where('organization_id', '=', org)
        .where('id', 'in', wanted.slice(at, at + 400))
        .execute();
      for (const { file, width, height } of rows) {
        if (kindOf(sources, file) || !width || !height) return most;
        const [w, h] = plannedSize(width, height, options);
        // a plan the options cannot give (NaN) is refused by the worker's admission
        largest = Math.max(largest, width * height, Math.min(most, w * h) || 0);
      }
    }
    return largest;
  }

  /** `process_batch`: queue one `process_single_image` per image, with `batch_complete` after the last. */
  async function processBatch(
    [jobArg, orgArg]: [string, string],
    ctx: TaskContext,
    jobs: Jobs,
  ): Promise<void> {
    const org = orgOf(orgArg);
    const job = org === null ? null : await loadJob(jobArg, org);
    if (job === null || org === null) {
      ctx.log('ProcessingJob not found');
      return;
    }
    if (job.status === 'cancelled') return;
    const snapshot = parseObject(job.options_snapshot);
    let imageIds: string[] = Array.isArray(snapshot['image_ids'])
      ? (snapshot['image_ids'] as unknown[]).filter((v): v is string => typeof v === 'string')
      : [];
    if (imageIds.length === 0 && job.batch_id) {
      const rows = await liveBatchImages(db, job.batch_id)
        .select('bi.image_id')
        .orderBy('bi.order')
        .orderBy('bi.added_at')
        .execute();
      imageIds = rows.map((r) => uuidOut(r.image_id));
    }
    if (imageIds.length === 0) {
      await db
        .updateTable('processing_processingjob')
        .set({
          status: 'failed',
          error_summary: JSON.stringify([{ error: 'No images to process' }]),
          completed_at: toDbDate(new Date()),
        })
        .where('id', '=', job.id)
        .where('organization_id', '=', org)
        .where('status', '!=', 'cancelled')
        .execute();
      return;
    }
    const calls = imageIds.map((id) => [uuidOut(job.id), id, String(job.organization_id)]);
    // An upscale takes minutes, not seconds: room for the largest input the model takes (`taskLimits`)
    const upscaling = [2, 3, 4].includes(Number(snapshot['upscale_scale']));
    const limits = imageTaskLimits(
      await largestPixels(imageIds, org, snapshot as Options),
      upscaling ? deps.upscale.limits() : undefined,
    );
    // The status change and the queued group are one commit: a cancel since the read stays cancelled, nothing is queued
    await tx(db, async (trx) => {
      const started = await trx
        .updateTable('processing_processingjob')
        .set({ status: 'running', total_images: imageIds.length, started_at: toDbDate(new Date()) })
        .where('id', '=', job.id)
        .where('organization_id', '=', org)
        .where('status', '!=', 'cancelled')
        .executeTakeFirst();
      if (!Number(started.numUpdatedRows)) return;
      await jobs.enqueueGroup(
        PROCESS_SINGLE_TASK.name,
        calls,
        {
          name: BATCH_COMPLETE_TASK.name,
          kwargs: { job_id: uuidOut(job.id), organization_id: String(job.organization_id) },
        },
        { limits, db: trx },
      );
    });
  }

  const batchNotStarted: NonNullable<TaskDefinition['onFailure']> = async (reason, args) => {
    const [jobArg, orgArg] = args as [string, string];
    const org = orgOf(orgArg);
    const id = bodyUuid(String(jobArg));
    if (org === null || id === null) return null;
    await db
      .updateTable('processing_processingjob')
      .set({
        status: 'failed',
        error_summary: JSON.stringify([
          { error: FAILURE_MESSAGES[reason] ?? FAILURE_MESSAGES.error },
        ]),
        completed_at: toDbDate(new Date()),
      })
      .where('id', '=', id)
      .where('organization_id', '=', org)
      .where('status', '=', 'pending')
      .execute();
    return null;
  };

  /** `batch_complete`: the group's callback finalises the job from the members' results. */
  async function batchComplete([results]: [unknown[]], ctx: TaskContext): Promise<void> {
    const jobArg = ctx.kwargs['job_id'];
    const org = orgOf(ctx.kwargs['organization_id']);
    const job = org === null ? null : await loadJob(String(jobArg), org);
    if (job === null || org === null || job.status === 'cancelled') return;
    let successes = 0;
    let failures = 0;
    const errors: { image_id: string; error: string }[] = [];
    for (const result of Array.isArray(results) ? results : []) {
      const r = result as Partial<ImageResult> | null;
      if (typeof r !== 'object' || r === null) {
        failures += 1;
        errors.push({ image_id: 'unknown', error: String(result) });
      } else if (r.status === 'success') successes += 1;
      else if (r.status === 'skipped') continue;
      else {
        failures += 1;
        errors.push({ image_id: r.image_id ?? 'unknown', error: r.error ?? 'Unknown error' });
      }
    }
    const status = failures === 0 ? 'completed' : successes === 0 ? 'failed' : 'partial';
    await db
      .updateTable('processing_processingjob')
      .set({
        status,
        completed_images: successes,
        failed_images: failures,
        error_summary: JSON.stringify(errors),
        completed_at: toDbDate(new Date()),
      })
      .where('id', '=', job.id)
      .where('organization_id', '=', org)
      .where('status', '!=', 'cancelled')
      .execute();
  }

  function register(jobs: Jobs): void {
    jobs.defineTask<[string, string], void>(
      { ...PROCESS_BATCH_TASK, onFailure: batchNotStarted },
      (args, ctx) => processBatch(args, ctx, jobs),
    );
    const single: TaskBody<[string, string, string], ImageResult> = (args, ctx) =>
      processSingle(args, ctx);
    jobs.defineTask<[string, string, string], ImageResult>(
      {
        ...PROCESS_SINGLE_TASK,
        retryOn: (e) =>
          typeof (e as { code?: unknown } | null)?.code === 'string' &&
          /^E[A-Z0-9]+$/.test((e as { code: string }).code),
        onFailure: imageNotProcessed,
      },
      single,
    );
    jobs.defineTask<[unknown[]], void>(BATCH_COMPLETE_TASK, batchComplete);
  }

  return { register, processSingle, processBatch, batchComplete, recordFailure, discardCancelled };
}

export type ImageRun = ReturnType<typeof createImageRun>;
