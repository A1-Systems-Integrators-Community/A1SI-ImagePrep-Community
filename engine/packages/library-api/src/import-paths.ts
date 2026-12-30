// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Import by path: copy files from the user's disk into the library, each as an
// upload would be. Nothing here logs a path or a file name: ids, extensions and refusal codes only.
import { openRegularFile, checkFreeSpace, StorageError } from '@imageprep/storage';
import { Refused, createImage, hashSource, prepare, type Source } from './ingest.js';
import { uuidOut, type LibraryContext } from './format.js';

export interface PathResult {
  index: number;
  /** `present`: not imported, a picture with the same content is in that folder already. */
  status: 'ok' | 'present' | 'refused';
  id?: string;
  duplicate?: boolean;
  code?: string;
}

/** The name's extension for a log line: lower case, letters and digits, at most 8 characters, never the name. */
export function extension(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return '';
  const ext = name.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]+$/.test(ext) ? ext.slice(0, 8) : '';
}

const report = (
  ctx: LibraryContext,
  index: number,
  ext: string,
  result: PathResult,
): PathResult => {
  ctx.deps.log(JSON.stringify({ event: 'import_path', ext, ...result }));
  return result;
};

/**
 * Whether the folder an import goes into has been deleted since the import began. The top of the library (null) is
 * always there.
 */
export async function folderGone(
  ctx: LibraryContext,
  orgId: number,
  folderId: string | null,
): Promise<boolean> {
  if (folderId === null) return false;
  const folder = await ctx.deps.db
    .selectFrom('images_folder')
    .select('id')
    .where('id', '=', folderId)
    .where('organization_id', '=', orgId)
    .executeTakeFirst();
  return folder === undefined;
}

/**
 * The live picture of that folder (null: the library's top) with this file's content, whatever either is called, or
 * undefined. So an import that is run again, after a Cancel or a failure, adds only what is missing. A deleted picture
 * is not there, nor is one whose file is missing (importing it again is how it is got back). The file is read only when
 * a picture of its size is there.
 */
async function inFolder(
  ctx: LibraryContext,
  orgId: number,
  folderId: string | null,
  source: Source,
): Promise<string | undefined> {
  // larger than any picture: left for the size refusal, unread
  const largest = Math.max(ctx.limits.maxFileSize, ...ctx.kinds.map((k) => k.maxFileSize));
  if (source.size > largest) return undefined;
  const sameSize = await ctx.deps.db
    .selectFrom('images_image')
    .select(['id', 'file', 'content_hash'])
    .where('organization_id', '=', orgId)
    .where('folder_id', folderId === null ? 'is' : '=', folderId)
    .where('file_size', '=', source.size)
    .where('is_deleted', '=', 0)
    .execute();
  if (sameSize.length === 0) return undefined;
  const hash = await hashSource(source);
  for (const row of sameSize) {
    // a file that cannot be looked at counts as missing: a second copy is better than a picture left broken
    if (row.content_hash === hash && (await ctx.files.exists(row.file).catch(() => false))) {
      return row.id;
    }
  }
  return undefined;
}

/** One path. `tagIds` and `folderId` are already checked against the organization. */
export async function importPath(
  ctx: LibraryContext,
  input: {
    orgId: number;
    userId: number;
    index: number;
    path: string;
    /** A folder import's root: the file opened must lie in it. */
    within?: string;
    folderId: string | null;
    tagIds: number[];
  },
): Promise<PathResult> {
  const { index } = input;
  let ext = '';
  let handle;
  try {
    const opened = await openRegularFile(input.path, {
      dataDirs: ctx.dataDirs,
      within: input.within,
    });
    handle = opened.handle;
    const name = input.path.replaceAll('\\', '/').split('/').pop()!;
    ext = extension(name);
    const source = { handle, size: opened.size };
    const present = await inFolder(ctx, input.orgId, input.folderId, source);
    if (present !== undefined) {
      return report(ctx, index, ext, { index, status: 'present', id: uuidOut(present) });
    }
    try {
      await checkFreeSpace(ctx.files.root, opened.size);
    } catch (error) {
      if (error instanceof StorageError && error.code === 'insufficient_space')
        throw new Refused('insufficient_space');
      throw error;
    }
    const prepared = await prepare(ctx, name, source);
    const created = await createImage(ctx, {
      orgId: input.orgId,
      userId: input.userId,
      prepared,
      source,
      displayName: name,
      markDuplicate: true,
      extra: { folder_id: input.folderId, tagIds: input.tagIds },
      targetGone: 'refuse',
    });
    return report(ctx, index, ext, {
      index,
      status: 'ok',
      id: uuidOut(created.id),
      duplicate: created.duplicate,
    });
  } catch (error) {
    const code =
      (error as { code?: unknown; name?: string }).name === 'Refused'
        ? String((error as { code: string }).code)
        : null;
    if (code !== null) return report(ctx, index, ext, { index, status: 'refused', code });
    // A dropped share, a bad sector, a full disk: the class only, never its text (a path).
    const errno = (error as NodeJS.ErrnoException).code;
    if (errno === 'ENOSPC' || errno === 'EDQUOT') {
      return report(ctx, index, ext, { index, status: 'refused', code: 'insufficient_space' });
    }
    if (typeof errno === 'string' && /^E[A-Z]+$/.test(errno)) {
      return report(ctx, index, ext, { index, status: 'refused', code: 'unreadable' });
    }
    // Anything else is this one file's too: the others are still imported.
    ctx.deps.log(`Import of one file failed: ${error instanceof Error ? error.name : 'error'}`);
    return report(ctx, index, ext, { index, status: 'refused', code: 'import_failed' });
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
