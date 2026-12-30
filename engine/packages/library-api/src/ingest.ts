// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Bringing a file into the library: the stored name, its kind, the size limit, the magic bytes, the parse (isolated), the hash, and the row. Nothing here logs a path or a file name.
import { createHash } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { checkFreeSpace, StorageError } from '@imageprep/storage';
import { z } from 'zod';
import { HttpError, coerceChar } from '@imageprep/contract';
import { tx } from '@imageprep/db';
import { safeName } from './download-names.js';
import { newId, nowDb, uuidOut, type LibraryContext } from './format.js';
import { ProbeRefusal } from './probe.js';
import { HEAD_LENGTH, kindOf, type FileKind } from './kinds.js';
import { ImageSafetyError, validateFileSize } from './safety.js';

/** A file that is not taken in, with a fixed `code` (never a message with the content). */
export class Refused extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'Refused';
  }
}

export const CHUNK = 1 << 20;

/** The file being ingested: an open handle on a path the shell named, and its size. */
export interface Source {
  handle: FileHandle;
  size: number;
}

export async function readHead(source: Source, n: number): Promise<Buffer> {
  const buf = Buffer.alloc(Math.min(n, source.size));
  const { bytesRead } = await source.handle.read(buf, 0, buf.length, 0);
  return buf.subarray(0, bytesRead);
}

/** The whole file, refusing (`changed`) when its length is not what was measured. */
export async function readAll(source: Source): Promise<Buffer> {
  const buf = Buffer.alloc(source.size);
  let at = 0;
  while (at < buf.length) {
    const { bytesRead } = await source.handle.read(buf, at, buf.length - at, at);
    if (bytesRead === 0) break;
    at += bytesRead;
  }
  const extra = await source.handle.read(Buffer.alloc(1), 0, 1, at);
  if (at !== buf.length || extra.bytesRead !== 0) throw new Refused('changed');
  return buf;
}

export async function hashSource(source: Source): Promise<string> {
  const digest = createHash('sha256');
  const buf = Buffer.alloc(CHUNK);
  let at = 0;
  for (;;) {
    const { bytesRead } = await source.handle.read(buf, 0, CHUNK, at);
    if (bytesRead === 0) break;
    digest.update(buf.subarray(0, bytesRead));
    at += bytesRead;
  }
  if (at !== source.size) throw new Refused('changed');
  return digest.digest('hex');
}

/** The base name a file is stored under (spaces to `_`, other unsafe characters dropped, then storage's `safeName`), or
 *  null when the name has nothing usable. A picture's kind is read from this, never the client's spelling. */
export function storedUploadName(filename: string): string | null {
  const stripped = filename
    .trim()
    .replaceAll(' ', '_')
    .replace(/[^-\p{L}\p{N}_.]/gu, '');
  if (stripped === '' || stripped === '.' || stripped === '..') return null;
  return safeName(stripped);
}

/** The content types the library reads itself. */
export const IMAGE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
  'image/tiff',
] as const;

/** The content type the first bytes name, among the formats taken in. */
export function sniffType(h: Buffer): (typeof IMAGE_TYPES)[number] | null {
  if (h.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (h.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'image/png';
  if (h.toString('latin1', 0, 4) === 'RIFF' && h.toString('latin1', 8, 12) === 'WEBP')
    return 'image/webp';
  if (
    h.toString('latin1', 4, 8) === 'ftyp' &&
    ['avif', 'avis'].includes(h.toString('latin1', 8, 12))
  ) {
    return 'image/avif';
  }
  const four = h.toString('latin1', 0, 4);
  if (four === 'II*\0' || four === 'MM\0*') return 'image/tiff';
  return null;
}

export interface Prepared {
  storedName: string;
  contentType: string;
  size: number;
  contentHash: string;
  width: number | null;
  height: number | null;
  exif: Record<string, unknown>;
}

/** The probe's refusals as codes (`ingest.parse_image`). */
export async function parseImage(
  ctx: LibraryContext,
  data: Buffer,
): Promise<{ width: number; height: number; exif: Record<string, unknown> }> {
  try {
    return await ctx.probe.parse(data, ctx.limits);
  } catch (error) {
    if (error instanceof ImageSafetyError) throw new Refused(error.code);
    if (error instanceof ProbeRefusal) throw new Refused(error.code);
    throw new Refused('invalid_image');
  }
}

/** What the module says of the file's first bytes; its own refusal by its code. */
function isOfKind(kind: FileKind, name: string, head: Uint8Array): boolean {
  try {
    return kind.matches(name, head);
  } catch (error) {
    if (error instanceof HttpError && error.code) throw new Refused(error.code);
    throw error;
  }
}

/** Checks a file before anything is stored. */
export async function prepare(
  ctx: LibraryContext,
  name: string,
  source: Source,
): Promise<Prepared> {
  const storedName = storedUploadName(name);
  if (storedName === null) throw new Refused('invalid_filename');
  const kind = kindOf(ctx.kinds, storedName);
  try {
    validateFileSize(source.size, kind?.maxFileSize ?? ctx.limits.maxFileSize);
  } catch {
    throw new Refused('file_too_large');
  }
  const head = await readHead(source, HEAD_LENGTH);
  if (kind) {
    if (!isOfKind(kind, storedName, head)) throw new Refused(kind.mismatch);
    return {
      storedName,
      contentType: kind.contentType,
      size: source.size,
      contentHash: await hashSource(source),
      width: null,
      height: null,
      exif: {},
    };
  }
  const contentType = sniffType(head);
  if (contentType === null) throw new Refused('unsupported_type');
  const data = await readAll(source);
  const { width, height, exif } = await parseImage(ctx, data);
  return {
    storedName,
    contentType,
    size: source.size,
    contentHash: createHash('sha256').update(data).digest('hex'),
    width,
    height,
    exif,
  };
}

/** A display name without control, format (bidi, zero-width, BOM) and line-separator characters. */
export function cleanDisplayName(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '').trim();
}

/** A name in a request body (an image's `filename`, a tag's or folder's `name`): a character field over the name
 *  `cleanDisplayName` leaves, so a name that is nothing but such characters is blank. A NUL is left for the field, which
 *  refuses it. The control and format characters are removed on purpose: a bidi override in a name can disguise it in
 *  every list that shows it. */
export const displayNameField = (max: number) =>
  z.preprocess(
    (value) =>
      typeof value === 'string' ? value.replace(/(?!\0)[\p{Cc}\p{Cf}\u2028\u2029]/gu, '') : value,
    coerceChar({ max }),
  );

/** `duplicate_name`: `photo.png` becomes `photo (Duplicate).png`. */
export function duplicateName(name: string): string {
  const dot = name.lastIndexOf('.');
  const base = dot < 0 ? '' : name.slice(0, dot);
  return base ? `${base} (Duplicate).${name.slice(dot + 1)}` : `${name} (Duplicate)`;
}

export interface ImageExtras {
  id?: string;
  folder_id?: string | null;
  notes?: string;
  ai_detection_score?: number | null;
  ai_detection_engine?: string;
  ai_score_updated_at?: string | null;
  ai_score_details?: unknown[];
  created_at?: string;
  tagIds?: number[];
}

export interface CreateInput {
  orgId: number;
  userId: number;
  prepared: Prepared;
  source: Source;
  displayName: string;
  markDuplicate: boolean;
  extra?: ImageExtras;
  /** Queue the thumbnails and the score (an import does; a bundle import does too). */
  derive?: boolean;
  /**
   * For a long import, during which the person can delete the folder or a tag it writes into: what of the target is
   * gone by now is left off the row (`drop`), or the file is refused `folder_not_found` for a folder (`refuse`).
   */
  targetGone?: 'refuse' | 'drop';
}

/** Stores the original and its row, and queues its thumbnails and score. Returns the new row's id (the database
 *  form) and whether the content duplicates a live image of this organization. */
export async function createImage(
  ctx: LibraryContext,
  input: CreateInput,
): Promise<{ id: string; duplicate: boolean }> {
  const { db } = ctx.deps;
  const { prepared, orgId, extra = {} } = input;
  const duplicate =
    (await db
      .selectFrom('images_image')
      .select('id')
      .where('organization_id', '=', orgId)
      .where('content_hash', '=', prepared.contentHash)
      .where('is_deleted', '=', 0)
      .executeTakeFirst()) !== undefined;
  const cleaned = cleanDisplayName(input.displayName) || prepared.storedName;
  const displayName = duplicate && input.markDuplicate ? duplicateName(cleaned) : cleaned;
  const id = extra.id ?? newId();
  const key = `${orgId}/${uuidOut(id)}/${prepared.storedName}`;
  await storeOriginal(ctx, key, prepared, input.source);
  try {
    await tx(db, async (trx) => {
      // Looked at where the row is written, so nothing can go between the look and the write
      let folderId = extra.folder_id ?? null;
      let tagIds = extra.tagIds ?? [];
      if (input.targetGone && folderId !== null) {
        const folder = await trx
          .selectFrom('images_folder')
          .select('id')
          .where('id', '=', folderId)
          .where('organization_id', '=', orgId)
          .executeTakeFirst();
        if (!folder) {
          if (input.targetGone === 'refuse') throw new Refused('folder_not_found');
          folderId = null;
        }
      }
      if (input.targetGone && tagIds.length) {
        const tags = await trx
          .selectFrom('images_tag')
          .select('id')
          .where('id', 'in', tagIds)
          .where('organization_id', '=', orgId)
          .execute();
        tagIds = tags.map((t) => t.id);
      }
      await trx
        .insertInto('images_image')
        .values({
          id,
          file: key,
          filename: displayName.slice(0, 255),
          content_type: prepared.contentType,
          file_size: prepared.size,
          content_hash: prepared.contentHash,
          width: prepared.width,
          height: prepared.height,
          ai_detection_score: extra.ai_detection_score ?? null,
          ai_detection_engine: extra.ai_detection_engine ?? '',
          ai_score_updated_at: extra.ai_score_updated_at ?? null,
          ai_score_details: JSON.stringify(extra.ai_score_details ?? []),
          exif_data: JSON.stringify(prepared.exif),
          notes: extra.notes ?? '',
          is_deleted: 0,
          deleted_at: null,
          created_at: extra.created_at ?? nowDb(ctx),
          folder_id: folderId,
          organization_id: orgId,
          uploaded_by_id: input.userId,
        })
        .execute();
      if (tagIds.length) {
        await trx
          .insertInto('images_image_tags')
          .values(tagIds.map((tag_id) => ({ image_id: id, tag_id })))
          .execute();
      }
    });
  } catch (error) {
    await ctx.files.delete(key).catch(() => undefined);
    throw error;
  }
  if (input.derive !== false) await queueDerived(ctx, id, orgId);
  return { id, duplicate };
}

async function storeOriginal(
  ctx: LibraryContext,
  key: string,
  prepared: Prepared,
  source: Source,
): Promise<void> {
  try {
    await checkFreeSpace(ctx.files.root, prepared.size);
    const stream = source.handle.createReadStream({ start: 0, autoClose: false });
    const stored = await ctx.files.put(key, stream, { maxBytes: prepared.size });
    if (stored.sha256 !== prepared.contentHash) {
      await ctx.files.delete(key).catch(() => undefined);
      throw new Refused('changed');
    }
  } catch (error) {
    if (error instanceof StorageError && error.code === 'insufficient_space')
      throw new Refused('insufficient_space');
    if (error instanceof StorageError && error.code === 'too_large') throw new Refused('changed');
    throw error;
  }
}

export async function queueDerived(
  ctx: LibraryContext,
  imageId: string,
  orgId: number,
): Promise<void> {
  const args = [uuidOut(imageId), String(orgId)];
  await ctx.enqueue('processing.generate_thumbnails', args);
  await ctx.enqueue('images.score_image', args);
}

/** A picture deleted before its thumbnails or score were made had those tasks skip it: queue what is missing. */
export async function queueMissing(
  ctx: LibraryContext,
  orgId: number,
  imageIds: readonly string[],
): Promise<void> {
  if (imageIds.length === 0) return;
  const { db } = ctx.deps;
  const rows = await db
    .selectFrom('images_image')
    .select(['id', 'ai_score_updated_at'])
    .where('id', 'in', [...imageIds])
    .where('organization_id', '=', orgId)
    .execute();
  const thumbnailed = await db
    .selectFrom('images_outputimage')
    .select('source_id')
    .distinct()
    .where('source_id', 'in', [...imageIds])
    .where('kind', '=', 'thumbnail')
    .execute();
  const have = new Set(thumbnailed.map((o) => o.source_id));
  for (const row of rows) {
    const args = [uuidOut(row.id), String(orgId)];
    if (!have.has(row.id)) await ctx.enqueue('processing.generate_thumbnails', args);
    if (row.ai_score_updated_at === null) await ctx.enqueue('images.score_image', args);
  }
}
