// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Checks on the user's own files and disk (opening a regular file, whether a path is inside the data folder, free space).
// Nothing here puts a path into an error.
import { constants, existsSync, realpathSync } from 'node:fs';
import { lstat, open, realpath, statfs } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Refused, StorageError } from './errors.js';
import { realpathDeepest } from './library.js';

export const FREE_SPACE_MARGIN = 64 * 1024 * 1024;

/** Refuses (insufficient_space) when `folder`'s disk cannot hold `needed` bytes and the margin. */
export async function checkFreeSpace(folder: string, needed: number): Promise<void> {
  let free: number;
  try {
    const s = await statfs(folder);
    free = Number(s.bavail) * Number(s.bsize);
  } catch {
    throw new StorageError('io');
  }
  if (free < needed + FREE_SPACE_MARGIN) throw new StorageError('insufficient_space');
}

/** Whether `target` is inside one of `dirs` (the data folder, the library): any error counts as inside. */
export function insideDataDir(target: string, dirs: readonly string[]): boolean {
  try {
    const real = realpathDeepest(path.resolve(target));
    return dirs.some((dir) => {
      const base = realpathSync.native(dir);
      const rel = path.relative(base, real);
      return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    });
  } catch {
    return true;
  }
}

/**
 * What an import or export must keep out of: the whole folder the app keeps its things in, so that one profile's
 * library can't be read or written from another. It is told by the shape the shell gives it
 * (`desktop/src/profiles.ts`): `<app>/profiles/p-<16 hex>`, or `<app>/data` beside a `profiles` folder. Any other data
 * folder stands alone.
 */
export function appFolder(dataDir: string): string {
  const parent = path.dirname(dataDir);
  if (path.basename(parent) === 'profiles' && /^p-[0-9a-f]{16}$/.test(path.basename(dataDir)))
    return path.dirname(parent);
  const besideProfiles =
    path.basename(dataDir) === 'data' && existsSync(path.join(parent, 'profiles'));
  return besideProfiles ? parent : dataDir;
}

/** A Windows device path, `\\?\...` or `\\.\...` in either separator: never a file the user picked. A network share
 *  (`\\host\share\...`) is not one: import by path accepts it. */
export const isDevicePath = (p: string): boolean => /^[\\/]{2}[?.][\\/]/.test(p);

/** Whether `child` is `folder` or below it (both already resolved). */
export function isWithin(folder: string, child: string): boolean {
  const rel = path.relative(folder, child);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** Whether the file behind `handle` is the one `file` now resolves to, inside `folder`. Asked after the open: a folder
 *  swapped for a link on the way to the file then shows as a resolved path outside, or as another file inside. */
async function openedWithin(file: string, handle: FileHandle, folder: string): Promise<boolean> {
  try {
    const real = await realpath(file);
    if (!isWithin(await realpath(folder), real)) return false;
    const [there, here] = await Promise.all([
      lstat(real, { bigint: true }),
      handle.stat({ bigint: true }),
    ]);
    return there.ino === here.ino && there.dev === here.dev;
  } catch {
    return false;
  }
}

/** Opens a regular file the caller named: no directory, link, device or pipe, nothing inside the data folder, and the
 *  file opened is the file checked. With `within`, the file opened must also lie in that folder (a folder import: no
 *  link below it leads the read elsewhere). The caller closes the handle. */
export async function openRegularFile(
  file: string,
  options: { dataDirs: readonly string[]; within?: string },
): Promise<{ handle: FileHandle; size: number }> {
  if (typeof file !== 'string' || file === '' || file.includes('\0') || !path.isAbsolute(file)) {
    throw new Refused('invalid_path');
  }
  if (file.split(/[\\/]/).includes('..')) throw new Refused('invalid_path');
  if (isDevicePath(file)) throw new Refused('invalid_path');
  let before;
  try {
    before = await lstat(file, { bigint: true });
  } catch (e) {
    throw new Refused((e as NodeJS.ErrnoException).code === 'ENOENT' ? 'not_found' : 'unreadable');
  }
  if (before.isSymbolicLink()) throw new Refused('symlink');
  if (before.isDirectory()) throw new Refused('directory');
  if (!before.isFile()) throw new Refused('not_regular');
  if (insideDataDir(file, options.dataDirs)) throw new Refused('inside_library');
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  let handle: FileHandle;
  try {
    handle = await open(file, flags);
  } catch {
    throw new Refused('unreadable');
  }
  try {
    const after = await handle.stat({ bigint: true });
    if (
      !after.isFile() ||
      (before.ino !== 0n && (before.ino !== after.ino || before.dev !== after.dev))
    ) {
      throw new Refused('changed');
    }
    if (options.within !== undefined && !(await openedWithin(file, handle, options.within))) {
      throw new Refused('changed');
    }
    return { handle, size: Number(after.size) };
  } catch (e) {
    await handle.close().catch(() => undefined);
    throw e;
  }
}
