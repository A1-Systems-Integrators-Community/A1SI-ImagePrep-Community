// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The `.imageprep` library bundle: one organization's library as a ZIP, for backup, another
// machine and a fixture. Layout: `manifest.json`, one JSON-lines file per table (`tables/<table>.jsonl`) and the files
// (`files/images/<image id>`, `files/outputs/<output id>`). Nothing is read or written by an archive's own names: files
// go under keys built here, so a hostile entry name cannot reach a path.
//
// Export streams. Import streams too and is NOT one transaction (it would hold SQLite's write lock for minutes): every
// image is its own unit. **Identity is the bundle's id:** an image, output, job or history row keeps the id the bundle
// gives it (a valid UUID not used by a row of another organization), so a rerun finds what an earlier run made and adds
// only what is missing. An image whose hash is that of a live image that is not in this bundle is a duplicate of the
// library's own content and is skipped with its outputs and history; two images of the bundle with the same bytes stay
// two images. Rows whose id is not a UUID get fresh ids and are not resumable.
//
// **Cancel**: both ask their `Tracker` between files and rows. A stopped export removes its temp file and
// writes nothing at the destination. A stopped import keeps every picture it finished, with its batch membership; running
// it again adds the rest.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, lstat, open, readFile, rename, rm, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { toDbDate, tx, type Db } from '@imageprep/db';
import {
  ZipError,
  ZipWriter,
  checkFreeSpace,
  insideDataDir,
  openRegularFile,
  readZip,
  writableSink,
  type ZipEntryInfo,
  type ZipReader,
} from '@imageprep/storage';
import {
  apiDate,
  newId,
  nowDb,
  parseJson,
  uuidOut,
  bodyUuid,
  isRecord,
  type LibraryContext,
} from './format.js';
import {
  Refused,
  prepare,
  cleanDisplayName,
  createImage,
  sniffType,
  CHUNK,
  type Source,
} from './ingest.js';
import { ProbeRefusal } from './probe.js';
import { kindOf } from './kinds.js';
import { ImageSafetyError, outputCapBytes } from './safety.js';
import { UNTRACKED, type Tracker } from './transfers.js';
import { undelete } from './undelete.js';

export const FORMAT = 'imageprep-library';
export const SCHEMA_VERSION = 1;
export const SUFFIX = '.imageprep';
export const TABLES = [
  'tags',
  'folders',
  'presets',
  'batches',
  'jobs',
  'images',
  'outputs',
  'history',
  'batch_images',
] as const;
type Table = (typeof TABLES)[number];
// A desktop library of 100,000 originals with a few variants each is under this; a much higher bound would limit memory
// only loosely (the central directory is listed in full).
export const MAX_ENTRIES = 500_000;
/** Folder rows a bundle may bring, and how deep they may nest. */
export const MAX_FOLDERS = 100_000;
export const MAX_FOLDER_DEPTH = 64;
export const MAX_LINE = 1 << 20;
export const MAX_TABLE_BYTES = 2 ** 30;
export const MAX_TABLE_RATIO = 500;
export const MAX_TOTAL_BYTES = 2 ** 40;
export const MAX_ROWS = 2_000_000;
/** No row of ours comes near it; SQLite refuses JSON nested over 1,000 deep, and that ended the whole import. */
export const MAX_ROW_DEPTH = 64;

/** A bundle that cannot be written or read, with a fixed `code` for the answer. */
export class BundleError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'BundleError';
  }
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const NAME = new RegExp(
  `^(?:manifest\\.json|tables/([a-z_]+)\\.jsonl|files/(?:images|outputs)/${UUID})$`,
);

const IMAGE_FIELDS = [
  'filename',
  'notes',
  'ai_detection_score',
  'ai_detection_engine',
  'ai_score_updated_at',
  'ai_score_details',
  'created_at',
  'folder_id',
];
const OUTPUT_FIELDS = [
  'kind',
  'preset_label',
  'quality',
  'ai_detection_score',
  'ai_detection_engine',
  'ai_score_details',
  'quality_metrics',
  'exif_data',
  'created_at',
  'job_id',
  'source_id',
];
const JOB_FIELDS = [
  'name',
  'options_snapshot',
  'status',
  'total_images',
  'completed_images',
  'failed_images',
  'error_summary',
  'started_at',
  'completed_at',
  'created_at',
  'preset_id',
  'batch_id',
];
const HISTORY_FIELDS = [
  'operation',
  'parameters',
  'status',
  'error_message',
  'duration_ms',
  'created_at',
  'image_id',
  'job_id',
  'output_id',
];
const ROW_FIELDS: Record<Table, ReadonlySet<string>> = {
  tags: new Set(['id', 'name', 'color']),
  folders: new Set(['id', 'name', 'parent_id']),
  presets: new Set(['id', 'options']),
  batches: new Set(['id', 'name', 'description', 'created_at', 'updated_at']),
  jobs: new Set(['id', ...JOB_FIELDS]),
  images: new Set(['id', 'sha256', 'tags', 'stored_name', ...IMAGE_FIELDS]),
  outputs: new Set(['id', 'sha256', ...OUTPUT_FIELDS]),
  history: new Set(['id', ...HISTORY_FIELDS]),
  batch_images: new Set(['id', 'batch_id', 'image_id', 'order']),
};

type Row = Record<string, unknown>;

// ---- small value helpers ----------------------------------------------------------------------------------------

const str = (value: unknown, limit: number, fallback = ''): string =>
  typeof value === 'string' ? value.slice(0, limit) : fallback;
const ref = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const score = (value: unknown): number | null =>
  typeof value === 'number' && value >= 0 && value <= 1 ? value : null;
/** Whether lists and objects are nested more than `levels` deep; it looks no further than that. */
const deeperThan = (value: unknown, levels: number): boolean =>
  typeof value === 'object' &&
  value !== null &&
  (levels === 0 || Object.values(value).some((inner) => deeperThan(inner, levels - 1)));
const jsonList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const jsonDict = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const isHex = (value: unknown): boolean =>
  typeof value === 'string' && /^#[0-9A-Fa-f]{6}$/.test(value);
const isInt31 = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < 2 ** 31;
/** A UUID string in its canonical form, else null. */
const uuidOf = (value: unknown): string | null => {
  const hex = bodyUuid(value);
  return hex === null ? null : uuidOut(hex);
};

const ISO =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}(?::?\d{2})?)$/;
/** An aware ISO 8601 datetime as database text; null for anything else (a naive one included). */
function when(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = ISO.exec(value.trim());
  if (!m) return null;
  let tz = m[5]!;
  if (tz !== 'Z') {
    const digits = tz.slice(1).replace(':', '');
    tz = `${tz[0]}${digits.slice(0, 2)}:${digits.slice(2) || '00'}`;
  }
  const ms = Date.parse(
    `${m[1]}T${m[2]}:${m[3] ?? '00'}.${(m[4] ?? '').padEnd(3, '0').slice(0, 3)}${tz}`,
  );
  return Number.isNaN(ms) ? null : toDbDate(new Date(ms));
}

/** A datetime in the bundle's JSON: ISO 8601, milliseconds only when there are any, `Z`. */
function jsonDate(text: string | null): string | null {
  if (text === null) return null;
  const [date, time] = text.split(' ');
  const [hms, frac = ''] = time!.split('.');
  return `${date}T${hms}${/^0*$/.test(frac) ? '' : `.${frac.slice(0, 3)}`}Z`;
}

const line = (row: Row): Buffer => Buffer.from(`${JSON.stringify(row)}\n`, 'utf8');
const free = (ctx: LibraryContext) => ctx.files.root;

// ---- export ---------------------------------------------------------------------------------------------------

async function* chunked<T>(
  items: AsyncIterable<T> | T[],
  toBuffer: (item: T) => Buffer,
): AsyncGenerator<Buffer> {
  for await (const item of items) yield toBuffer(item);
}

export interface ExportResult {
  counts: Record<string, number>;
  bytes: number;
  missing_files: number;
}

export async function exportLibrary(
  ctx: LibraryContext,
  orgId: number,
  destination: string,
  tracker: Tracker = UNTRACKED,
): Promise<ExportResult> {
  const halt = () => {
    if (tracker.cancelled()) throw new BundleError('cancelled');
  };
  const { db } = ctx.deps;
  if (
    typeof destination !== 'string' ||
    // this OS's rule: a Windows path on POSIX is a relative name and would be written into the working folder
    !path.isAbsolute(destination) ||
    destination.includes('\0') ||
    destination.split(/[\\/]/).includes('..')
  ) {
    throw new BundleError('invalid_path');
  }
  const name = path.basename(destination);
  if (!name.toLowerCase().endsWith(SUFFIX) || name.length === SUFFIX.length)
    throw new BundleError('bad_extension');
  // Refused here, not by errno: Windows reports a name past its limit with other codes than POSIX (A-29)
  const nameLength = process.platform === 'win32' ? name.length : Buffer.byteLength(name);
  if (nameLength > 255) throw new BundleError('invalid_path');
  const parent = path.dirname(destination);
  const parentStat = await stat(parent).catch(() => null);
  if (!parentStat?.isDirectory()) throw new BundleError('invalid_path');
  if (insideDataDir(parent, ctx.dataDirs)) throw new BundleError('inside_library');
  const exists = async () => (await lstat(destination).catch(() => null)) !== null;
  if (await exists()) throw new BundleError('exists');
  const estimate = await estimateBytes(ctx, orgId);
  try {
    await checkFreeSpace(parent, estimate);
  } catch {
    throw new BundleError('insufficient_space');
  }
  halt();
  const temp = path.join(parent, `.imageprep-${randomBytes(6).toString('hex')}.part`);
  const sink = createWriteStream(temp, { flags: 'wx', mode: 0o600 });
  const closed = new Promise<void>((resolve, reject) => {
    sink.once('close', resolve);
    sink.once('error', reject);
  });
  closed.catch(() => undefined);
  try {
    const zip = new ZipWriter(writableSink(sink));
    const { counts, missing } = await writeAll(ctx, orgId, zip, db, tracker, halt);
    const manifest = {
      format: FORMAT,
      schema_version: SCHEMA_VERSION,
      app_version: '0',
      created_at: new Date().toISOString(),
      counts,
    };
    await zip.addBuffer('manifest.json', Buffer.from(JSON.stringify(manifest)), {
      method: 'deflate',
    });
    await zip.finish();
    sink.end();
    await closed;
    // The last moment a Cancel counts: past this the whole file is in place
    halt();
    // link-then-unlink: a file created in the gap is never replaced (rename would overwrite it)
    let linked = false;
    try {
      await link(temp, destination);
      linked = true;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? '';
      if (code === 'EEXIST') throw new BundleError('exists');
      if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV'].includes(code)) throw e;
      // a filesystem without hard links: the check and the rename, the best that can be done there
      if (await exists()) throw new BundleError('exists');
      await rename(temp, destination);
    }
    // the export is in place; a temp name that cannot be removed now is only a leftover
    if (linked) await unlink(temp).catch(() => undefined);
    return { counts, bytes: (await stat(destination)).size, missing_files: missing };
  } catch (error) {
    sink.destroy();
    // Closed before it is removed: Windows keeps a file that is still open
    await closed.catch(() => undefined);
    await rm(temp, { force: true });
    // A name or a folder the file system refuses is the caller's path, not a server error (A-29)
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (['ENAMETOOLONG', 'EACCES', 'EPERM', 'EROFS', 'ELOOP'].includes(code))
      throw new BundleError('invalid_path');
    throw error;
  }
}

async function estimateBytes(ctx: LibraryContext, orgId: number): Promise<number> {
  const { db } = ctx.deps;
  const images = await db
    .selectFrom('images_image')
    .select((eb) => eb.fn.sum<number>('file_size').as('n'))
    .where('organization_id', '=', orgId)
    .where('is_deleted', '=', 0)
    .executeTakeFirst();
  const outputs = await db
    .selectFrom('images_outputimage as o')
    .innerJoin('images_image as i', 'i.id', 'o.source_id')
    .select((eb) => eb.fn.sum<number>('o.file_size').as('n'))
    .where('i.organization_id', '=', orgId)
    .where('i.is_deleted', '=', 0)
    .where('o.kind', '=', 'variant')
    .executeTakeFirst();
  return Number(images?.n ?? 0) + Number(outputs?.n ?? 0);
}

async function writeAll(
  ctx: LibraryContext,
  orgId: number,
  zip: ZipWriter,
  db: Db,
  tracker: Tracker,
  halt: () => void,
): Promise<{ counts: Record<string, number>; missing: number }> {
  const hashes = new Map<string, string>();
  const presentImages = new Set<string>();
  const presentOutputs = new Set<string>();
  let missing = 0;

  const addStored = async (
    entry: string,
    key: string,
    id: string,
    into: Set<string>,
  ): Promise<void> => {
    halt();
    let opened;
    try {
      opened = await ctx.files.openSized(key);
    } catch {
      missing += 1;
      tracker.step();
      return;
    }
    const digest = createHash('sha256');
    const source = (async function* () {
      for await (const chunk of opened.stream) {
        halt();
        digest.update(chunk as Buffer);
        yield chunk as Buffer;
      }
    })();
    await zip.addFile(entry, source, { method: 'store', size: opened.size });
    hashes.set(id, digest.digest('hex'));
    into.add(id);
    tracker.step();
  };

  const images = await db
    .selectFrom('images_image')
    .selectAll()
    .where('organization_id', '=', orgId)
    .where('is_deleted', '=', 0)
    .orderBy('created_at')
    .orderBy('id')
    .execute();
  const imageIds = images.map((i) => i.id);
  const outputs = imageIds.length
    ? await db
        .selectFrom('images_outputimage')
        .selectAll()
        .where('source_id', 'in', imageIds)
        .where('kind', '=', 'variant')
        .orderBy('created_at')
        .orderBy('id')
        .execute()
    : [];
  tracker.report(0, images.length + outputs.length);
  for (const image of images)
    await addStored(`files/images/${uuidOut(image.id)}`, image.file, image.id, presentImages);
  for (const output of outputs) {
    if (!presentImages.has(output.source_id)) {
      tracker.step();
      continue;
    }
    await addStored(`files/outputs/${uuidOut(output.id)}`, output.file, output.id, presentOutputs);
  }

  const out = (id: string | null): string | null => (id === null ? null : uuidOut(id));
  const tagLinks = imageIds.length
    ? await db
        .selectFrom('images_image_tags')
        .select(['image_id', 'tag_id'])
        .where('image_id', 'in', imageIds)
        .execute()
    : [];
  const tagsBy = new Map<string, number[]>();
  for (const l of tagLinks)
    (tagsBy.get(l.image_id) ?? tagsBy.set(l.image_id, []).get(l.image_id)!).push(l.tag_id);

  const producers: Record<Table, () => AsyncIterable<Row> | Row[] | Promise<Row[]>> = {
    tags: async () =>
      (
        await db
          .selectFrom('images_tag')
          .selectAll()
          .where('organization_id', '=', orgId)
          .orderBy('id')
          .execute()
      ).map((t) => ({ id: t.id, name: t.name, color: t.color })),
    folders: async () =>
      (
        await db
          .selectFrom('images_folder')
          .selectAll()
          .where('organization_id', '=', orgId)
          .orderBy('created_at')
          .execute()
      ).map((f) => ({ id: uuidOut(f.id), name: f.name, parent_id: out(f.parent_id) })),
    presets: async () => {
      if (!ctx.presets) return [];
      const rows = await db
        .selectFrom('processing_processingpreset')
        .selectAll()
        .where('organization_id', '=', orgId)
        .where('is_system', '=', 0)
        .execute();
      return rows.map((p) => ({
        id: uuidOut(p.id),
        options: ctx.presets!.exportOptions(p as unknown as Record<string, unknown>),
      }));
    },
    batches: async () =>
      (
        await db
          .selectFrom('batches_batch')
          .selectAll()
          .where('organization_id', '=', orgId)
          .orderBy('created_at')
          .execute()
      ).map((b) => ({
        id: uuidOut(b.id),
        name: b.name,
        description: b.description,
        created_at: jsonDate(b.created_at),
        updated_at: jsonDate(b.updated_at),
      })),
    jobs: async () =>
      (
        await db
          .selectFrom('processing_processingjob')
          .selectAll()
          .where('organization_id', '=', orgId)
          .orderBy('created_at')
          .execute()
      ).map((j) => ({
        id: uuidOut(j.id),
        name: j.name,
        options_snapshot: parseJson(j.options_snapshot, {}),
        status: j.status,
        total_images: j.total_images,
        completed_images: j.completed_images,
        failed_images: j.failed_images,
        error_summary: parseJson(j.error_summary, []),
        started_at: jsonDate(j.started_at),
        completed_at: jsonDate(j.completed_at),
        created_at: jsonDate(j.created_at),
        preset_id: out(j.preset_id),
        batch_id: out(j.batch_id),
      })),
    images: () =>
      images
        .filter((i) => presentImages.has(i.id))
        .map((i) => ({
          id: uuidOut(i.id),
          sha256: hashes.get(i.id)!,
          tags: tagsBy.get(i.id) ?? [],
          filename: i.filename,
          // The name the file is stored under: its kind and size limit come from this, not the display name.
          stored_name: i.file.slice(i.file.lastIndexOf('/') + 1),
          notes: i.notes,
          ai_detection_score: i.ai_detection_score,
          ai_detection_engine: i.ai_detection_engine,
          ai_score_updated_at: jsonDate(i.ai_score_updated_at),
          ai_score_details: parseJson(i.ai_score_details, []),
          created_at: jsonDate(i.created_at),
          folder_id: out(i.folder_id),
        })),
    outputs: () =>
      outputs
        .filter((o) => presentOutputs.has(o.id))
        .map((o) => ({
          id: uuidOut(o.id),
          sha256: hashes.get(o.id)!,
          kind: o.kind,
          preset_label: o.preset_label,
          quality: o.quality,
          ai_detection_score: o.ai_detection_score,
          ai_detection_engine: o.ai_detection_engine,
          ai_score_details: parseJson(o.ai_score_details, []),
          quality_metrics: parseJson(o.quality_metrics, {}),
          exif_data: parseJson(o.exif_data, {}),
          created_at: jsonDate(o.created_at),
          job_id: out(o.job_id),
          source_id: uuidOut(o.source_id),
        })),
    history: async () => {
      const rows = imageIds.length
        ? await db
            .selectFrom('processing_processinghistory')
            .selectAll()
            .where('image_id', 'in', imageIds)
            .orderBy('created_at')
            .orderBy('id')
            .execute()
        : [];
      return rows
        .filter((h) => presentImages.has(h.image_id))
        .map((h) => ({
          id: uuidOut(h.id),
          operation: h.operation,
          parameters: parseJson(h.parameters, {}),
          status: h.status,
          error_message: h.error_message,
          duration_ms: h.duration_ms,
          created_at: jsonDate(h.created_at),
          image_id: uuidOut(h.image_id),
          job_id: out(h.job_id),
          output_id:
            h.output_id !== null && presentOutputs.has(h.output_id) ? uuidOut(h.output_id) : null,
        }));
    },
    batch_images: async () => {
      const rows = await db
        .selectFrom('batches_batchimage as bi')
        .innerJoin('batches_batch as b', 'b.id', 'bi.batch_id')
        .select(['bi.id', 'bi.batch_id', 'bi.image_id', 'bi.order'])
        .where('b.organization_id', '=', orgId)
        .where('bi.image_id', 'in', imageIds.length ? imageIds : ['none'])
        .orderBy('bi.id')
        .execute();
      return rows
        .filter((r) => presentImages.has(r.image_id))
        .map((r) => ({
          id: r.id,
          batch_id: uuidOut(r.batch_id),
          image_id: uuidOut(r.image_id),
          order: r.order,
        }));
    },
  };

  const counts: Record<string, number> = {};
  for (const table of TABLES) {
    halt();
    const rows = await producers[table]();
    let n = 0;
    const source = chunked(rows as Row[], (row) => {
      halt();
      n += 1;
      return line(row);
    });
    await zip.addFile(`tables/${table}.jsonl`, source, { method: 'deflate' });
    counts[table] = n;
  }
  return { counts, missing };
}

// ---- import ---------------------------------------------------------------------------------------------------

const importing = new WeakSet<object>();

export interface ImportResult {
  counts: Record<string, number>;
  duplicates: number;
  skipped: Record<string, number>;
  /** A Cancel (or the app closing) left the rest of the bundle untouched. */
  stopped: 'cancelled' | null;
}

/** Asked before each row: true, once and from then on, when the import is to go no further. */
type Halt = () => boolean;

/** The refusal code carried by any of the three `Refused` classes (storage's, ingest's, ours). */
const codeOf = (error: unknown): string | null =>
  error instanceof Refused ||
  error instanceof BundleError ||
  (error instanceof Error && error.name === 'Refused')
    ? (error as unknown as { code: string }).code
    : null;

export async function importLibrary(
  ctx: LibraryContext,
  orgId: number,
  userId: number,
  source: string,
  tracker: Tracker = UNTRACKED,
): Promise<ImportResult> {
  if (importing.has(ctx.deps.db)) throw new BundleError('busy');
  importing.add(ctx.deps.db);
  try {
    return await importFrom(ctx, orgId, userId, source, tracker);
  } finally {
    importing.delete(ctx.deps.db);
  }
}

async function importFrom(
  ctx: LibraryContext,
  orgId: number,
  userId: number,
  source: string,
  tracker: Tracker,
): Promise<ImportResult> {
  let opened;
  try {
    opened = await openRegularFile(source, { dataDirs: ctx.dataDirs });
  } catch (error) {
    const code = codeOf(error);
    if (code) throw new BundleError(code);
    throw error;
  }
  try {
    if (!source.toLowerCase().endsWith(SUFFIX)) throw new BundleError('bad_extension');
    let reader: ZipReader;
    try {
      reader = await readZip(opened.handle, { maxEntries: MAX_ENTRIES });
      if (reader.declaredEntries > MAX_ENTRIES) throw new BundleError('invalid_archive');
    } catch (error) {
      if (error instanceof ZipError) throw new BundleError('invalid_archive');
      throw error;
    }
    return await runImport(ctx, orgId, userId, reader, tracker);
  } catch (error) {
    if (error instanceof ZipError) throw new BundleError('invalid_archive');
    if ((error as NodeJS.ErrnoException | undefined)?.code?.startsWith?.('Z_'))
      throw new BundleError('invalid_archive');
    const code = codeOf(error);
    if (code && !(error instanceof BundleError)) throw new BundleError(code);
    throw error;
  } finally {
    await opened.handle.close();
  }
}

async function checkArchive(
  ctx: LibraryContext,
  reader: ZipReader,
): Promise<Map<string, ZipEntryInfo>> {
  const infos = await reader.list();
  if (infos.length > MAX_ENTRIES) throw new BundleError('invalid_archive');
  const entries = new Map<string, ZipEntryInfo>();
  let total = 0;
  let packed = 0;
  for (const info of infos) {
    const match = NAME.exec(info.name);
    if (!match || info.isDir || (info.flags & 1) !== 0) throw new BundleError('invalid_archive');
    if (info.method !== 0 && info.method !== 8) throw new BundleError('invalid_archive');
    if (match[1] !== undefined && !(TABLES as readonly string[]).includes(match[1]))
      throw new BundleError('unknown_table');
    if (entries.has(info.name)) throw new BundleError('invalid_archive');
    if (match[1] !== undefined || info.name === 'manifest.json') {
      const limit = info.name === 'manifest.json' ? 1 << 16 : MAX_TABLE_BYTES;
      if (info.size > limit || info.size > Math.max(info.compressedSize, 1) * MAX_TABLE_RATIO)
        throw new BundleError('invalid_archive');
    } else if (info.method !== 0 || info.size !== info.compressedSize) {
      // An export stores its pictures as they are. One that unpacks to more, or entries that share the same bytes
      // (`packed` below), would fill the disk from a small file.
      throw new BundleError('invalid_archive');
    }
    total += info.size;
    packed += info.compressedSize;
    entries.set(info.name, info);
  }
  if (total > MAX_TOTAL_BYTES || packed > reader.fileSize) throw new BundleError('invalid_archive');
  try {
    await checkFreeSpace(free(ctx), total);
  } catch {
    throw new BundleError('insufficient_space');
  }
  return entries;
}

async function collect(stream: AsyncIterable<Buffer | Uint8Array>, limit: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) throw new BundleError('invalid_archive');
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts);
}

async function readManifest(reader: ZipReader, entries: Map<string, ZipEntryInfo>): Promise<Row> {
  const info = entries.get('manifest.json');
  if (!info) throw new BundleError('invalid_archive');
  let manifest: unknown;
  try {
    manifest = JSON.parse((await collect(reader.openEntry(info), 1 << 16)).toString('utf8'));
  } catch (error) {
    if (error instanceof BundleError) throw error;
    if (error instanceof SyntaxError) throw new BundleError('invalid_archive');
    throw error;
  }
  if (!isRecord(manifest) || manifest.format !== FORMAT) throw new BundleError('invalid_archive');
  const version = manifest.schema_version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1)
    throw new BundleError('invalid_archive');
  if (version > SCHEMA_VERSION) throw new BundleError('schema_too_new');
  return manifest;
}

/** A table's rows, one line at a time; a line that is not an object with known fields and an id is `{}` (counted
 *  skipped by the caller). */
async function* rows(
  reader: ZipReader,
  entries: Map<string, ZipEntryInfo>,
  table: Table,
): AsyncGenerator<Row> {
  const info = entries.get(`tables/${table}.jsonl`);
  if (!info) return;
  const allowed = ROW_FIELDS[table];
  let count = 0;
  let pending: Buffer[] = [];
  let pendingSize = 0;
  const parseLine = (raw: Buffer): Row => {
    count += 1;
    if (count > MAX_ROWS) throw new BundleError('invalid_archive');
    let row: unknown;
    try {
      row = JSON.parse(raw.toString('utf8'));
    } catch {
      return {};
    }
    return isRecord(row) &&
      Object.keys(row).every((k) => allowed.has(k)) &&
      'id' in row &&
      !deeperThan(row, MAX_ROW_DEPTH)
      ? row
      : {};
  };
  for await (const chunk of reader.openEntry(info)) {
    let rest = Buffer.from(chunk);
    for (;;) {
      const nl = rest.indexOf(10);
      if (nl < 0) {
        pending.push(rest);
        pendingSize += rest.length;
        if (pendingSize > MAX_LINE) throw new BundleError('invalid_archive');
        break;
      }
      const piece = rest.subarray(0, nl + 1);
      const whole = Buffer.concat([...pending, piece]);
      pending = [];
      pendingSize = 0;
      if (whole.length > MAX_LINE) throw new BundleError('invalid_archive');
      yield parseLine(whole);
      rest = rest.subarray(nl + 1);
    }
  }
  if (pendingSize > 0) yield parseLine(Buffer.concat(pending));
}

/** A table's rows in memory; more than `limit` is refused at the row past it, with nothing further read. */
export const collectRows = async (
  reader: ZipReader,
  entries: Map<string, ZipEntryInfo>,
  table: Table,
  limit = MAX_ROWS,
): Promise<Row[]> => {
  const out: Row[] = [];
  for await (const row of rows(reader, entries, table)) {
    if (out.length === limit) throw new BundleError('invalid_archive');
    out.push(row);
  }
  return out;
};

async function runImport(
  ctx: LibraryContext,
  orgId: number,
  userId: number,
  reader: ZipReader,
  tracker: Tracker,
): Promise<ImportResult> {
  const { db } = ctx.deps;
  const state: Pick<ImportResult, 'stopped'> = { stopped: null };
  const halt: Halt = () => {
    if (!tracker.cancelled()) return false;
    state.stopped = 'cancelled';
    return true;
  };
  const entries = await checkArchive(ctx, reader);
  const manifest = await readManifest(reader, entries);
  const counts: Record<string, number> = Object.fromEntries(TABLES.map((t) => [t, 0]));
  const skipped: Record<string, number> = {};
  const skip = (code: string) => {
    skipped[code] = (skipped[code] ?? 0) + 1;
  };

  // Progress counts the files: one per picture and per output
  tracker.report(0, [...entries.keys()].filter((name) => name.startsWith('files/')).length);

  // tags, by name
  const tagMap = new Map<string, number>();
  for await (const row of rows(reader, entries, 'tags')) {
    if (halt()) break;
    const name = cleanDisplayName(str(row.name, 100));
    if (!name || !('id' in row)) {
      skip('invalid_row');
      continue;
    }
    // one transaction: the person can be making a tag of that name meanwhile
    const id = await tx(db, async (trx) => {
      const found = await trx
        .selectFrom('images_tag')
        .select('id')
        .where('organization_id', '=', orgId)
        .where('name', '=', name)
        .executeTakeFirst();
      if (found) return found.id;
      const made = await trx
        .insertInto('images_tag')
        .values({
          name,
          color: isHex(row.color) ? (row.color as string) : '#6B7280',
          organization_id: orgId,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      counts.tags! += 1;
      return made.id;
    });
    tagMap.set(String(row.id), id);
  }

  const folderMap = await importFolders(ctx, reader, entries, orgId, userId, counts, skip, halt);
  const presetMap = await importPresets(ctx, reader, entries, orgId, counts, skip, halt);
  const batchMap = await importBatches(ctx, reader, entries, orgId, userId, counts, skip, halt);

  const imageMap = new Map<string, string>();
  const existingMap = new Map<string, string>();
  let duplicates = 0;
  const bundleIds = new Set<string>();
  for await (const row of rows(reader, entries, 'images')) {
    const id = uuidOf(row.id);
    if (id) bundleIds.add(id);
  }
  for await (const row of rows(reader, entries, 'images')) {
    if (halt()) break;
    const old = uuidOf(row.id);
    const info = old ? entries.get(`files/images/${old}`) : undefined;
    if (old === null || !info) {
      skip('invalid_row');
      continue;
    }
    try {
      const result = await importImage(
        ctx,
        reader,
        info,
        row,
        orgId,
        userId,
        folderMap,
        tagMap,
        old,
        bundleIds,
      );
      if (result.kind === 'created') {
        imageMap.set(old, result.id);
        counts.images! += 1;
      } else if (result.kind === 'resumed') {
        imageMap.set(old, result.id);
        duplicates += 1;
      } else {
        existingMap.set(old, result.id);
        duplicates += 1;
      }
    } catch (error) {
      const code = error instanceof Refused ? error.code : codeOf(error);
      if (!code || error instanceof BundleError) throw error;
      skip(code);
    } finally {
      tracker.step();
    }
  }

  const needed = await neededJobs(reader, entries, imageMap);
  const jobMap = await importJobs(
    ctx,
    reader,
    entries,
    orgId,
    userId,
    needed,
    presetMap,
    batchMap,
    counts,
    skip,
    halt,
  );
  const outputMap = await importOutputs(
    ctx,
    reader,
    entries,
    orgId,
    imageMap,
    jobMap,
    counts,
    skip,
    halt,
    tracker,
  );
  await importHistory(ctx, reader, entries, orgId, imageMap, jobMap, outputMap, counts, skip, halt);
  // Not stopped by a Cancel: the pictures brought in are put in their batches (rows only)
  await importBatchImages(
    ctx,
    reader,
    entries,
    orgId,
    batchMap,
    new Map([...existingMap, ...imageMap]),
    counts,
  );
  ctx.deps.log(
    `Library imported into org ${orgId}: ${JSON.stringify(counts)}, ${duplicates} duplicates, skipped ${JSON.stringify(skipped)} (schema ${String(manifest.schema_version)}${state.stopped ? ', cancelled' : ''})`,
  );
  return { counts, duplicates, skipped, stopped: state.stopped };
}

// The person can delete a folder, a tag, a batch, a preset or a job while an import runs. Each row is written in a
// transaction that looks first, and leaves off what has gone.

async function folderHere(db: Db, orgId: number, id: string): Promise<boolean> {
  const row = await db
    .selectFrom('images_folder')
    .select('id')
    .where('id', '=', id)
    .where('organization_id', '=', orgId)
    .executeTakeFirst();
  return row !== undefined;
}

async function batchHere(db: Db, orgId: number, id: string): Promise<boolean> {
  const row = await db
    .selectFrom('batches_batch')
    .select('id')
    .where('id', '=', id)
    .where('organization_id', '=', orgId)
    .executeTakeFirst();
  return row !== undefined;
}

async function presetHere(db: Db, orgId: number, id: string): Promise<boolean> {
  const row = await db
    .selectFrom('processing_processingpreset')
    .select('id')
    .where('id', '=', id)
    .where((eb) => eb.or([eb('organization_id', '=', orgId), eb('organization_id', 'is', null)]))
    .executeTakeFirst();
  return row !== undefined;
}

/** Those of the job ids that are still this organization's jobs. */
async function jobsHere(db: Db, orgId: number, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const found = await db
    .selectFrom('processing_processingjob')
    .select('id')
    .where('id', 'in', ids)
    .where('organization_id', '=', orgId)
    .execute();
  return new Set(found.map((row) => row.id));
}

/** Those of the output ids that are still outputs of this organization's pictures. */
async function outputsHere(db: Db, orgId: number, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const found = await db
    .selectFrom('images_outputimage as o')
    .innerJoin('images_image as i', 'i.id', 'o.source_id')
    .select('o.id')
    .where('o.id', 'in', ids)
    .where('i.organization_id', '=', orgId)
    .execute();
  return new Set(found.map((row) => row.id));
}

async function importFolders(
  ctx: LibraryContext,
  reader: ZipReader,
  entries: Map<string, ZipEntryInfo>,
  orgId: number,
  userId: number,
  counts: Record<string, number>,
  skip: (c: string) => void,
  halt: Halt,
): Promise<Map<string, string>> {
  const { db } = ctx.deps;
  const all = await collectRows(reader, entries, 'folders', MAX_FOLDERS);
  const folderMap = new Map<string, string>();
  const rows = new Map<string, Row>();
  for (const r of all) if (Object.keys(r).length && typeof r.id === 'string') rows.set(r.id, r);
  let skippedRows = all.length - rows.size;
  // Parents before children, in one pass over a children index: a cycle, a missing parent or a chain deeper than
  // MAX_FOLDER_DEPTH is never reached and is skipped.
  const children = new Map<string | null, string[]>();
  for (const [key, row] of rows) {
    const parentKey = ref(row.parent_id);
    if (parentKey === null && row.parent_id !== null && row.parent_id !== undefined) {
      rows.delete(key);
      skippedRows += 1;
      continue;
    }
    const list = children.get(parentKey) ?? [];
    list.push(key);
    children.set(parentKey, list);
  }
  let level = children.get(null) ?? [];
  // Folders the person deleted while this ran, and all below them: left out, and not invalid rows
  const gone = new Set<string>();
  for (let depth = 1; level.length > 0 && depth <= MAX_FOLDER_DEPTH; depth++) {
    const next: string[] = [];
    for (const key of level) {
      if (halt()) return folderMap; // the folders not reached are not invalid rows
      const row = rows.get(key)!;
      const name = cleanDisplayName(str(row.name, 255));
      if (!name) {
        // its children are unreachable without it; all of them count as skipped below
        continue;
      }
      const parentKey = ref(row.parent_id);
      const parent = parentKey === null ? null : (folderMap.get(parentKey) ?? null);
      const id =
        parentKey !== null && gone.has(parentKey)
          ? null
          : await tx(db, async (trx) => {
              if (parent !== null && !(await folderHere(trx, orgId, parent))) return null;
              let q = trx
                .selectFrom('images_folder')
                .select('id')
                .where('organization_id', '=', orgId)
                .where('name', '=', name);
              q =
                parent === null
                  ? q.where('parent_id', 'is', null)
                  : q.where('parent_id', '=', parent);
              const found = await q.executeTakeFirst();
              if (found) return found.id;
              const made = newId();
              const now = nowDb(ctx);
              await trx
                .insertInto('images_folder')
                .values({
                  id: made,
                  name,
                  parent_id: parent,
                  organization_id: orgId,
                  created_by_id: userId,
                  created_at: now,
                  updated_at: now,
                })
                .execute();
              counts.folders! += 1;
              return made;
            });
      if (id === null) {
        gone.add(key);
        next.push(...(children.get(key) ?? []));
        continue;
      }
      folderMap.set(key, id);
      next.push(...(children.get(key) ?? []));
    }
    level = next;
  }
  for (let i = 0; i < skippedRows + (rows.size - folderMap.size - gone.size); i++)
    skip('invalid_row');
  return folderMap;
}

async function importPresets(
  ctx: LibraryContext,
  reader: ZipReader,
  entries: Map<string, ZipEntryInfo>,
  orgId: number,
  counts: Record<string, number>,
  skip: (c: string) => void,
  halt: Halt,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for await (const row of rows(reader, entries, 'presets')) {
    if (halt()) break;
    if (!isRecord(row.options) || typeof row.id !== 'string') {
      skip('invalid_row');
      continue;
    }
    // The preset validator belongs to the jobs API: without its port every preset is refused.
    const result = ctx.presets
      ? await ctx.presets.importOptions(orgId, row.options)
      : { code: 'invalid_preset' };
    if ('code' in result) {
      skip(result.code);
      continue;
    }
    map.set(row.id, result.id);
    if (result.created !== false) counts.presets! += 1;
  }
  return map;
}

async function importBatches(
  ctx: LibraryContext,
  reader: ZipReader,
  entries: Map<string, ZipEntryInfo>,
  orgId: number,
  userId: number,
  counts: Record<string, number>,
  skip: (c: string) => void,
  halt: Halt,
): Promise<Map<string, string>> {
  const { db } = ctx.deps;
  const map = new Map<string, string>();
  for await (const row of rows(reader, entries, 'batches')) {
    if (halt()) break;
    const name = cleanDisplayName(str(row.name, 255));
    const createdAt = when(row.created_at);
    if (!name || typeof row.id !== 'string') {
      skip('invalid_row');
      continue;
    }
    // one transaction: the person can be making a batch meanwhile
    const id = await tx(db, async (trx) => {
      if (createdAt) {
        const ms = Date.parse(`${createdAt.replace(' ', 'T')}Z`);
        const lo = toDbDate(new Date(ms - 1000));
        const hi = toDbDate(new Date(ms + 1000));
        const found = await trx
          .selectFrom('batches_batch')
          .select('id')
          .where('organization_id', '=', orgId)
          .where('name', '=', name)
          .where('created_at', '>=', lo)
          .where('created_at', '<=', hi)
          .orderBy('created_at')
          .executeTakeFirst();
        if (found) return found.id;
      }
      const made = newId();
      const now = nowDb(ctx);
      await trx
        .insertInto('batches_batch')
        .values({
          id: made,
          name,
          description: str(row.description, 10_000),
          image_count: 0,
          created_at: createdAt ?? now,
          updated_at: createdAt ?? now,
          created_by_id: userId,
          organization_id: orgId,
        })
        .execute();
      counts.batches! += 1;
      return made;
    });
    map.set(row.id, id);
  }
  return map;
}

type ImageResult = { kind: 'created' | 'resumed' | 'duplicate'; id: string };

/** Writes an entry to `spool` as it is inflated, at most `limit` bytes, and checks its hash; returns its size. */
async function spoolEntry(
  reader: ZipReader,
  info: ZipEntryInfo,
  spool: string,
  limit: number,
  expected: string,
): Promise<number> {
  const digest = createHash('sha256');
  let total = 0;
  await pipeline(
    reader.openEntry(info),
    new Transform({
      transform(chunk: Buffer, _enc, done) {
        total += chunk.length;
        if (total > limit) return done(new Refused('file_too_large'));
        digest.update(chunk);
        done(null, chunk);
      },
    }),
    createWriteStream(spool, { flags: 'wx', mode: 0o600 }),
  );
  if (digest.digest('hex') !== expected) throw new Refused('hash_mismatch');
  return total;
}

/** How much of an output is read to find its size, but for a TIFF, whose directory can be at its end. */
const HEADER_BYTES = 16 * 1024 * 1024;

async function importImage(
  ctx: LibraryContext,
  reader: ZipReader,
  info: ZipEntryInfo,
  row: Row,
  orgId: number,
  userId: number,
  folderMap: Map<string, string>,
  tagMap: Map<string, number>,
  old: string,
  bundleIds: Set<string>,
): Promise<ImageResult> {
  const { db } = ctx.deps;
  const expected = row.sha256;
  if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/.test(expected))
    throw new Refused('invalid_row');
  const name = str(row.filename, 255);
  if (!name) throw new Refused('invalid_filename');
  // A picture renamed without its extension is still what its stored file is.
  const storedAs = str(row.stored_name, 255) || name;
  const limit = kindOf(ctx.kinds, storedAs)?.maxFileSize ?? ctx.limits.maxFileSize;
  if (info.size > limit) throw new Refused('file_too_large');
  const oldHex = old.replaceAll('-', '');
  const addTags = async (imageId: string) => {
    const wanted = new Set<number>();
    for (const key of jsonList(row.tags)) {
      const tag = tagMap.get(String(key));
      if (tag !== undefined) wanted.add(tag);
    }
    if (!wanted.size) return;
    await tx(db, async (trx) => {
      const still = await trx
        .selectFrom('images_tag')
        .select('id')
        .where('id', 'in', [...wanted])
        .where('organization_id', '=', orgId)
        .execute();
      const have = new Set(
        (
          await trx
            .selectFrom('images_image_tags')
            .select('tag_id')
            .where('image_id', '=', imageId)
            .execute()
        ).map((t) => t.tag_id),
      );
      const missing = still.map((t) => t.id).filter((t) => !have.has(t));
      if (missing.length)
        await trx
          .insertInto('images_image_tags')
          .values(missing.map((tag_id) => ({ image_id: imageId, tag_id })))
          .execute();
    });
  };
  const same = await db
    .selectFrom('images_image')
    .select(['id', 'file', 'is_deleted'])
    .where('id', '=', oldHex)
    .where('organization_id', '=', orgId)
    .where('content_hash', '=', expected)
    .executeTakeFirst();
  if (same && !same.is_deleted) {
    await addTags(same.id);
    return { kind: 'resumed', id: uuidOut(same.id) };
  }
  // Deleted since: it comes back, or the purge would take it though the import said the library has it. One past its
  // 30 days, or whose file is gone, is brought in anew below (under another id).
  if (
    same &&
    (
      await undelete(db, ctx.files, ctx.deps.log, ctx.deps.clock.now(), 'images_image', orgId, [
        same.id,
      ])
    ).length > 0
  ) {
    await addTags(same.id);
    return { kind: 'created', id: uuidOut(same.id) };
  }
  const live = await db
    .selectFrom('images_image')
    .select('id')
    .where('organization_id', '=', orgId)
    .where('content_hash', '=', expected)
    .where('is_deleted', '=', 0)
    .execute();
  for (const candidate of live) {
    if (!bundleIds.has(uuidOut(candidate.id)))
      return { kind: 'duplicate', id: uuidOut(candidate.id) };
  }
  const spool = path.join(ctx.tmpDir, `bundle-${randomBytes(12).toString('hex')}`);
  try {
    const total = await spoolEntry(reader, info, spool, limit, expected);
    const handle = await open(spool, 'r');
    try {
      const source: Source = { handle, size: total };
      const prepared = await prepare(ctx, storedAs, source);
      try {
        await checkFreeSpace(free(ctx), total);
      } catch {
        throw new Refused('insufficient_space');
      }
      const folderKey = ref(row.folder_id);
      const taken = await db
        .selectFrom('images_image')
        .select('id')
        .where('id', '=', oldHex)
        .executeTakeFirst();
      const created = await createImage(ctx, {
        orgId,
        userId,
        prepared,
        source,
        displayName: name,
        markDuplicate: false,
        targetGone: 'drop',
        extra: {
          id: taken ? undefined : oldHex,
          folder_id: folderKey === null ? null : (folderMap.get(folderKey) ?? null),
          notes: str(row.notes, 100_000),
          ai_detection_score: score(row.ai_detection_score),
          ai_detection_engine: str(row.ai_detection_engine, 100),
          ai_score_updated_at: when(row.ai_score_updated_at),
          ai_score_details: jsonList(row.ai_score_details),
          created_at: when(row.created_at) ?? undefined,
        },
      });
      await addTags(created.id);
      return { kind: 'created', id: uuidOut(created.id) };
    } finally {
      await handle.close();
    }
  } finally {
    await rm(spool, { force: true });
  }
}

async function neededJobs(
  reader: ZipReader,
  entries: Map<string, ZipEntryInfo>,
  imageMap: Map<string, string>,
): Promise<Set<string>> {
  const needed = new Set<string>();
  for (const [table, key] of [
    ['outputs', 'source_id'],
    ['history', 'image_id'],
  ] as const) {
    for await (const row of rows(reader, entries, table)) {
      const image = ref(row[key]);
      if (image !== null && imageMap.has(image) && typeof row.job_id === 'string')
        needed.add(row.job_id);
    }
  }
  return needed;
}

const JOB_STATUSES = new Set(['completed', 'failed', 'partial']);

async function importJobs(
  ctx: LibraryContext,
  reader: ZipReader,
  entries: Map<string, ZipEntryInfo>,
  orgId: number,
  userId: number,
  needed: Set<string>,
  presetMap: Map<string, string>,
  batchMap: Map<string, string>,
  counts: Record<string, number>,
  skip: (c: string) => void,
  halt: Halt,
): Promise<Map<string, string>> {
  const { db } = ctx.deps;
  const map = new Map<string, string>();
  for await (const row of rows(reader, entries, 'jobs')) {
    const key = ref(row.id);
    if (key === null || !needed.has(key)) continue;
    if (halt()) break;
    const status =
      ref(row.status) !== null && JOB_STATUSES.has(row.status as string)
        ? (row.status as string)
        : 'cancelled';
    const numbers = [row.total_images, row.completed_images, row.failed_images];
    if (!numbers.every(isInt31)) {
      skip('invalid_row');
      continue;
    }
    const wanted = bodyUuid(key);
    const same = wanted
      ? await db
          .selectFrom('processing_processingjob')
          .select('id')
          .where('id', '=', wanted)
          .where('organization_id', '=', orgId)
          .executeTakeFirst()
      : undefined;
    if (same) {
      map.set(key, same.id);
      continue;
    }
    const taken = wanted
      ? await db
          .selectFrom('processing_processingjob')
          .select('id')
          .where('id', '=', wanted)
          .executeTakeFirst()
      : undefined;
    const id = wanted && !taken ? wanted : newId();
    const presetKey = ref(row.preset_id);
    const batchKey = ref(row.batch_id);
    const batch = batchKey === null ? undefined : batchMap.get(batchKey);
    const preset = presetKey === null ? undefined : presetMap.get(presetKey);
    await tx(db, async (trx) => {
      await trx
        .insertInto('processing_processingjob')
        .values({
          id,
          name: str(row.name, 255),
          options_snapshot: JSON.stringify(jsonDict(row.options_snapshot)),
          status,
          total_images: numbers[0] as number,
          completed_images: numbers[1] as number,
          failed_images: numbers[2] as number,
          error_summary: JSON.stringify(jsonList(row.error_summary)),
          started_at: when(row.started_at),
          completed_at: when(row.completed_at),
          created_at: when(row.created_at) ?? nowDb(ctx),
          batch_id: batch !== undefined && (await batchHere(trx, orgId, batch)) ? batch : null,
          created_by_id: userId,
          organization_id: orgId,
          preset_id: preset !== undefined && (await presetHere(trx, orgId, preset)) ? preset : null,
        })
        .execute();
    });
    map.set(key, id);
    counts.jobs! += 1;
  }
  return map;
}

async function importOutputs(
  ctx: LibraryContext,
  reader: ZipReader,
  entries: Map<string, ZipEntryInfo>,
  orgId: number,
  imageMap: Map<string, string>,
  jobMap: Map<string, string>,
  counts: Record<string, number>,
  skip: (c: string) => void,
  halt: Halt,
  tracker: Tracker,
): Promise<Map<string, string>> {
  const { db } = ctx.deps;
  const map = new Map<string, string>();
  const seen = new Set<string>();
  for await (const row of rows(reader, entries, 'outputs')) {
    if (halt()) break;
    tracker.step();
    const old = uuidOf(row.id);
    const sourceKey = ref(row.source_id);
    const source = sourceKey === null ? undefined : imageMap.get(sourceKey);
    if (old !== null && seen.has(old)) {
      skip('invalid_row');
      continue;
    }
    if (old !== null) seen.add(old);
    if (old !== null && source !== undefined) {
      const made = await db
        .selectFrom('images_outputimage as o')
        .innerJoin('images_image as i', 'i.id', 'o.source_id')
        .select('o.id')
        .where('o.id', '=', old.replaceAll('-', ''))
        // present only on this picture: one brought in anew finds its old ids on the picture it replaces
        .where('o.source_id', '=', source.replaceAll('-', ''))
        .where('i.organization_id', '=', orgId)
        .executeTakeFirst();
      if (made) {
        map.set(String(row.id), uuidOut(made.id));
        continue;
      }
    }
    const info = old ? entries.get(`files/outputs/${old}`) : undefined;
    if (old === null || !info || source === undefined) {
      if (
        old !== null &&
        source === undefined &&
        row.source_id !== null &&
        row.source_id !== undefined
      )
        continue;
      skip('invalid_row');
      continue;
    }
    try {
      const id = await importOutput(
        ctx,
        reader,
        info,
        row,
        orgId,
        source.replaceAll('-', ''),
        jobMap,
        old.replaceAll('-', ''),
      );
      map.set(String(row.id), uuidOut(id));
      counts.outputs! += 1;
    } catch (error) {
      const code = error instanceof Refused ? error.code : codeOf(error);
      if (!code || error instanceof BundleError) throw error;
      skip(code);
    }
  }
  return map;
}

async function importOutput(
  ctx: LibraryContext,
  reader: ZipReader,
  info: ZipEntryInfo,
  row: Row,
  orgId: number,
  sourceId: string,
  jobMap: Map<string, string>,
  wanted: string,
): Promise<string> {
  const kind = row.kind;
  if (kind !== 'variant' && kind !== 'thumbnail') throw new Refused('invalid_row');
  const expected = row.sha256;
  if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/.test(expected))
    throw new Refused('invalid_row');
  const limit = outputCapBytes(ctx.limits);
  if (info.size > limit) throw new Refused('file_too_large');
  const spool = path.join(ctx.tmpDir, `bundle-${randomBytes(12).toString('hex')}`);
  try {
    const total = await spoolEntry(reader, info, spool, limit, expected);
    if (total !== info.size) throw new Refused('file_too_large');
    return await storeOutput(ctx, spool, total, row, kind, orgId, sourceId, jobMap, wanted);
  } finally {
    await rm(spool, { force: true });
  }
}

/** The type and size from the spooled output's bytes, then its file and its row. */
async function storeOutput(
  ctx: LibraryContext,
  spool: string,
  total: number,
  row: Row,
  kind: 'variant' | 'thumbnail',
  orgId: number,
  sourceId: string,
  jobMap: Map<string, string>,
  wanted: string,
): Promise<string> {
  const { db } = ctx.deps;
  const head = Buffer.alloc(Math.min(total, HEADER_BYTES));
  const handle = await open(spool, 'r');
  try {
    await handle.read(head, 0, head.length, 0);
  } finally {
    await handle.close();
  }
  const contentType = sniffType(head.subarray(0, 16));
  if (contentType === null) throw new Refused('unsupported_type');
  let size: { width: number; height: number };
  try {
    const data = contentType === 'image/tiff' && total > head.length ? await readFile(spool) : head;
    size = await ctx.probe.headerSize(data, ctx.limits);
  } catch (error) {
    if (error instanceof ImageSafetyError) throw new Refused(error.code);
    if (error instanceof ProbeRefusal) throw new Refused(error.code);
    throw new Refused('invalid_image');
  }
  try {
    await checkFreeSpace(free(ctx), total);
  } catch {
    throw new Refused('insufficient_space');
  }
  const ext = contentType.split('/')[1]!;
  const jobKey = ref(row.job_id);
  const taken = await db
    .selectFrom('images_outputimage')
    .select('id')
    .where('id', '=', wanted)
    .executeTakeFirst();
  const id = taken ? newId() : wanted;
  const key = `${orgId}/outputs/${uuidOut(sourceId)}/${randomUUID()}.${ext}`;
  await ctx.files.put(key, createReadStream(spool), { maxBytes: total });
  const quality = row.quality;
  try {
    await tx(db, async (trx) => {
      const job = jobKey === null ? undefined : jobMap.get(jobKey);
      const kept = job !== undefined && (await jobsHere(trx, orgId, [job])).has(job);
      await trx
        .insertInto('images_outputimage')
        .values({
          id,
          kind,
          file: key,
          preset_label: str(row.preset_label, 255),
          format: ext,
          width: size.width,
          height: size.height,
          file_size: total,
          quality:
            typeof quality === 'number' &&
            Number.isInteger(quality) &&
            quality >= 1 &&
            quality <= 100
              ? quality
              : null,
          ai_detection_score: score(row.ai_detection_score),
          ai_detection_engine: str(row.ai_detection_engine, 100),
          ai_score_details: JSON.stringify(jsonList(row.ai_score_details)),
          quality_metrics: JSON.stringify(jsonDict(row.quality_metrics)),
          exif_data: JSON.stringify(jsonDict(row.exif_data)),
          created_at: when(row.created_at) ?? nowDb(ctx),
          job_id: kept ? job : null,
          source_id: sourceId,
        })
        .execute();
    });
  } catch (error) {
    await ctx.files.delete(key).catch(() => undefined);
    throw error;
  }
  return id;
}

const HISTORY_STATUSES = new Set(['success', 'failed', 'skipped']);

async function importHistory(
  ctx: LibraryContext,
  reader: ZipReader,
  entries: Map<string, ZipEntryInfo>,
  orgId: number,
  imageMap: Map<string, string>,
  jobMap: Map<string, string>,
  outputMap: Map<string, string>,
  counts: Record<string, number>,
  skip: (c: string) => void,
  halt: Halt,
): Promise<void> {
  const { db } = ctx.deps;
  let batch: { wanted: string | null; values: Record<string, unknown> }[] = [];
  const seen = new Set<string>();
  const flush = async () => {
    const wanted = batch.map((b) => b.wanted).filter((w): w is string => w !== null);
    // a row is already here only on the same picture; an id another picture's row holds gets a new one
    const taken = new Map<string, string>();
    if (wanted.length) {
      const found = await db
        .selectFrom('processing_processinghistory as h')
        .innerJoin('images_image as i', 'i.id', 'h.image_id')
        .select(['h.id', 'h.image_id', 'i.organization_id'])
        .where('h.id', 'in', wanted)
        .execute();
      found.forEach((f) => taken.set(f.id, f.organization_id === orgId ? (f.image_id ?? '') : ''));
    }
    const fresh: Record<string, unknown>[] = [];
    for (const item of batch) {
      if (item.wanted && !taken.has(item.wanted)) fresh.push({ ...item.values, id: item.wanted });
      else if (item.wanted && taken.get(item.wanted) === item.values.image_id) continue;
      else fresh.push({ ...item.values, id: newId() });
    }
    if (fresh.length) {
      await tx(db, async (trx) => {
        const ids = (key: 'job_id' | 'output_id') =>
          [...new Set(fresh.map((v) => v[key]))].filter((id) => typeof id === 'string');
        const jobs = await jobsHere(trx, orgId, ids('job_id'));
        const outputs = await outputsHere(trx, orgId, ids('output_id'));
        for (const v of fresh)
          await trx
            .insertInto('processing_processinghistory')
            .values({
              ...v,
              job_id: jobs.has(v.job_id as string) ? v.job_id : null,
              output_id: outputs.has(v.output_id as string) ? v.output_id : null,
            } as never)
            .execute();
      });
    }
    counts.history! += fresh.length;
    batch = [];
  };
  for await (const row of rows(reader, entries, 'history')) {
    const imageKey = ref(row.image_id);
    if (halt()) break;
    const imageId = imageKey === null ? undefined : imageMap.get(imageKey);
    if (imageId === undefined) continue;
    const operation = str(row.operation, 100);
    if (!operation || typeof row.status !== 'string' || !HISTORY_STATUSES.has(row.status)) {
      skip('invalid_row');
      continue;
    }
    const wanted = uuidOf(row.id);
    if (wanted !== null && seen.has(wanted)) {
      skip('invalid_row');
      continue;
    }
    if (wanted !== null) seen.add(wanted);
    const jobKey = ref(row.job_id);
    const outKey = ref(row.output_id);
    const mappedOut = outKey === null ? undefined : outputMap.get(outKey);
    batch.push({
      wanted: wanted === null ? null : wanted.replaceAll('-', ''),
      values: {
        image_id: imageId.replaceAll('-', ''),
        job_id: jobKey === null ? null : (jobMap.get(jobKey) ?? null),
        output_id: mappedOut === undefined ? null : mappedOut.replaceAll('-', ''),
        operation,
        parameters: JSON.stringify(jsonDict(row.parameters)),
        status: row.status,
        error_message: str(row.error_message, 10_000),
        duration_ms: isInt31(row.duration_ms) ? row.duration_ms : null,
        created_at: when(row.created_at) ?? nowDb(ctx),
      },
    });
    if (batch.length >= 500) await flush();
  }
  if (batch.length) await flush();
}

async function importBatchImages(
  ctx: LibraryContext,
  reader: ZipReader,
  entries: Map<string, ZipEntryInfo>,
  orgId: number,
  batchMap: Map<string, string>,
  imageIds: Map<string, string>,
  counts: Record<string, number>,
): Promise<void> {
  const { db } = ctx.deps;
  const touched = new Set<string>();
  for await (const row of rows(reader, entries, 'batch_images')) {
    const batchKey = ref(row.batch_id);
    const imageKey = ref(row.image_id);
    const batch = batchKey === null ? undefined : batchMap.get(batchKey);
    const image = imageKey === null ? undefined : imageIds.get(imageKey);
    if (batch === undefined || image === undefined || !isInt31(row.order)) continue;
    const imageHex = image.replaceAll('-', '');
    const order = row.order;
    await tx(db, async (trx) => {
      if (!(await batchHere(trx, orgId, batch))) return;
      const have = await trx
        .selectFrom('batches_batchimage')
        .select('id')
        .where('batch_id', '=', batch)
        .where('image_id', '=', imageHex)
        .executeTakeFirst();
      if (!have) {
        await trx
          .insertInto('batches_batchimage')
          .values({ batch_id: batch, image_id: imageHex, order, added_at: nowDb(ctx) })
          .execute();
        counts.batch_images! += 1;
      }
      touched.add(batch);
    });
  }
  for (const id of touched) {
    const n = await db
      .selectFrom('batches_batchimage')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('batch_id', '=', id)
      .executeTakeFirstOrThrow();
    await db
      .updateTable('batches_batch')
      .set({ image_count: Number(n.n) })
      .where('id', '=', id)
      .execute();
  }
}

export { apiDate, CHUNK };
