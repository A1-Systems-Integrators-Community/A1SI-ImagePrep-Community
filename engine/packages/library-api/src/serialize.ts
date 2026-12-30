// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The JSON the library routes send: tags, folders, images, outputs, history.
import type { FastifyRequest } from 'fastify';
import type { Selectable } from '@imageprep/db';
import type {
  ImagesFolderTable,
  ImagesImageTable,
  ImagesOutputimageTable,
  ImagesTagTable,
  ProcessingProcessinghistoryTable,
} from '@imageprep/db';
import { apiDate, fileUrl, parseJson, uuidOut, type LibraryContext } from './format.js';
import { kindOf } from './kinds.js';
import { purgeAt } from './undelete.js';

export const THUMBNAIL_SIZES = [96, 200, 400] as const;

export type ImageRow = Selectable<ImagesImageTable>;
export type OutputRow = Selectable<ImagesOutputimageTable>;
export type TagRow = Selectable<ImagesTagTable>;
export type FolderRow = Selectable<ImagesFolderTable>;
export type HistoryRow = Selectable<ProcessingProcessinghistoryTable>;

export const tagJson = (tag: Pick<TagRow, 'id' | 'name' | 'color'>) => ({
  id: tag.id,
  name: tag.name,
  color: tag.color,
});

export async function folderJson(ctx: LibraryContext, folder: FolderRow) {
  const { db } = ctx.deps;
  const images = await db
    .selectFrom('images_image')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .where('folder_id', '=', folder.id)
    .where('is_deleted', '=', 0)
    .executeTakeFirstOrThrow();
  const children = await db
    .selectFrom('images_folder')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .where('parent_id', '=', folder.id)
    .executeTakeFirstOrThrow();
  return {
    id: uuidOut(folder.id),
    name: folder.name,
    parent: folder.parent_id === null ? null : uuidOut(folder.parent_id),
    image_count: Number(images.n),
    subfolder_count: Number(children.n),
    created_at: apiDate(folder.created_at),
    updated_at: apiDate(folder.updated_at),
  };
}

export async function outputJson(ctx: LibraryContext, request: FastifyRequest, o: OutputRow) {
  return {
    id: uuidOut(o.id),
    source: uuidOut(o.source_id),
    job: o.job_id === null ? null : uuidOut(o.job_id),
    file_url: o.file
      ? await fileUrl(
          ctx,
          request,
          `/api/v1/images/${uuidOut(o.source_id)}/outputs/${uuidOut(o.id)}/file/`,
        )
      : null,
    preset_label: o.preset_label,
    format: o.format,
    width: o.width,
    height: o.height,
    file_size: o.file_size,
    quality: o.quality,
    ai_detection_score: o.ai_detection_score,
    ai_detection_engine: o.ai_detection_engine,
    ai_score_details: parseJson(o.ai_score_details, []),
    quality_metrics: parseJson(o.quality_metrics, {}),
    exif_data: parseJson(o.exif_data, {}),
    created_at: apiDate(o.created_at),
  };
}

export const historyJson = (h: HistoryRow) => ({
  id: uuidOut(h.id),
  job_id: h.job_id === null ? null : uuidOut(h.job_id),
  output_id: h.output_id === null ? null : uuidOut(h.output_id),
  operation: h.operation,
  parameters: parseJson(h.parameters, {}),
  status: h.status,
  error_message: h.error_message,
  duration_ms: h.duration_ms,
  // ISO 8601 with `+00:00`, the fraction only when not zero.
  created_at: h.created_at.replace(' ', 'T').replace(/\.000000$/, '') + '+00:00',
});

function thumbnailSize(label: string): number | null {
  const text = label.startsWith('thumbnail_') ? label.slice('thumbnail_'.length) : label;
  if (!/^[0-9]+$/.test(text)) return null;
  const size = Number(text);
  return (THUMBNAIL_SIZES as readonly number[]).includes(size) ? size : null;
}

/** The fields of every picture's answer, in their order. */
const LIST_FIELDS = [
  'id',
  'organization',
  'uploaded_by',
  'uploaded_by_username',
  'folder',
  'filename',
  'content_type',
  'file_url',
  'thumbnail_url',
  'thumbnails',
  'file_size',
  'width',
  'height',
  'ai_detection_score',
  'ai_detection_engine',
  'ai_score_updated_at',
  'ai_score_details',
  'tags',
  'exif_data',
  'notes',
  'is_deleted',
  'outputs_count',
  'created_at',
] as const;

/** The engine's own fields of a picture's answer, a deleted one's and the detail's too: a module's have other names. */
export const IMAGE_FIELDS: ReadonlySet<string> = new Set([
  ...LIST_FIELDS,
  'purge_at',
  'outputs',
  'processing_history',
]);

/** Images as the list and the detail show them. `ids` order is kept. */
export async function imagesJson(ctx: LibraryContext, request: FastifyRequest, rows: ImageRow[]) {
  if (rows.length === 0) return [];
  const { db } = ctx.deps;
  const ids = rows.map((r) => r.id);
  const tagRows = await db
    .selectFrom('images_image_tags as it')
    .innerJoin('images_tag as t', 't.id', 'it.tag_id')
    .select(['it.image_id', 't.id', 't.name', 't.color'])
    .where('it.image_id', 'in', ids)
    .orderBy('t.name')
    .execute();
  const tagsBy = new Map<string, ReturnType<typeof tagJson>[]>();
  for (const t of tagRows)
    (tagsBy.get(t.image_id) ?? tagsBy.set(t.image_id, []).get(t.image_id)!).push(tagJson(t));

  const thumbRows = await db
    .selectFrom('images_outputimage')
    .select(['id', 'source_id', 'preset_label', 'file'])
    .where('source_id', 'in', ids)
    .where('kind', '=', 'thumbnail')
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .execute();
  const thumbsBy = new Map<string, Map<number, { id: string }>>();
  for (const t of thumbRows) {
    const size = thumbnailSize(t.preset_label);
    if (size === null || !t.file) continue;
    const bySize =
      thumbsBy.get(t.source_id) ?? thumbsBy.set(t.source_id, new Map()).get(t.source_id)!;
    if (!bySize.has(size)) bySize.set(size, { id: t.id });
  }
  const counts = await db
    .selectFrom('images_outputimage')
    .select(['source_id', (eb) => eb.fn.countAll<number>().as('n')])
    .where('source_id', 'in', ids)
    .where('kind', '=', 'variant')
    .groupBy('source_id')
    .execute();
  const countBy = new Map(counts.map((c) => [c.source_id, Number(c.n)]));
  const uploaderIds = [
    ...new Set(rows.map((r) => r.uploaded_by_id).filter((v): v is number => v !== null)),
  ];
  const users = uploaderIds.length
    ? await db
        .selectFrom('auth_user')
        .select(['id', 'username'])
        .where('id', 'in', uploaderIds)
        .execute()
    : [];
  const nameBy = new Map(users.map((u) => [u.id, u.username]));

  const added = ctx.parts.flatMap((part) => Object.entries(part.imageFields ?? {}));
  const out = [];
  for (const row of rows) {
    const id = uuidOut(row.id);
    // No browser draws a TIFF original, or a module's kind: thumbnails stand in for it, and until one exists
    // there is no link to show. `images/{id}/download/` still gives the original.
    const undrawable =
      row.content_type === 'image/tiff' || kindOf(ctx.kinds, row.file) !== undefined;
    const bySize = thumbsBy.get(row.id) ?? new Map<number, { id: string }>();
    const outputUrl = (outputId: string) =>
      fileUrl(ctx, request, `/api/v1/images/${id}/outputs/${uuidOut(outputId)}/file/`);
    const originalUrl = () => fileUrl(ctx, request, `/api/v1/images/${id}/file/`);
    const largest = bySize.size ? bySize.get(Math.max(...bySize.keys()))! : null;
    const thumbnailUrl = largest
      ? await outputUrl(largest.id)
      : undrawable
        ? null
        : row.file
          ? await originalUrl()
          : null;
    const thumbnails: Record<string, string | null> = {};
    for (const size of THUMBNAIL_SIZES) {
      const t = bySize.get(size);
      thumbnails[String(size)] = t ? await outputUrl(t.id) : null;
    }
    const own = {
      id,
      organization: row.organization_id,
      uploaded_by: row.uploaded_by_id,
      uploaded_by_username:
        row.uploaded_by_id === null ? null : (nameBy.get(row.uploaded_by_id) ?? null),
      folder: row.folder_id === null ? null : uuidOut(row.folder_id),
      filename: row.filename,
      content_type: row.content_type,
      file_url: !row.file ? null : undrawable ? thumbnailUrl : await originalUrl(),
      thumbnail_url: thumbnailUrl,
      thumbnails,
      file_size: row.file_size,
      width: row.width,
      height: row.height,
      ai_detection_score: row.ai_detection_score,
      ai_detection_engine: row.ai_detection_engine,
      ai_score_updated_at: apiDate(row.ai_score_updated_at),
      ai_score_details: parseJson(row.ai_score_details, []),
      tags: tagsBy.get(row.id) ?? [],
      exif_data: parseJson(row.exif_data, {}),
      notes: row.notes,
      is_deleted: row.is_deleted === 1,
      // Only a deleted picture says when the purge takes it.
      ...(row.is_deleted === 1 && row.deleted_at ? { purge_at: purgeAt(row.deleted_at) } : {}),
      outputs_count: countBy.get(row.id) ?? 0,
      created_at: apiDate(row.created_at),
    } satisfies Record<(typeof LIST_FIELDS)[number], unknown>;
    out.push({
      ...own,
      ...Object.fromEntries(added.map(([name, value]) => [name, value(row)])),
    });
  }
  return out;
}
