// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** A folder of the app's must be a real folder owned by this user with no group or other bits; made 0700 when missing. */
import { lstatSync, mkdirSync } from 'node:fs';

export class DataDirError extends Error {}

export function ensurePrivate(
  dir: string,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
  what = 'data folder',
): void {
  let stat;
  try {
    stat = lstatSync(dir);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') throw new DataDirError(`the ${what} cannot be read (${code})`);
    // Windows reports a missing path under a file as ENOENT (POSIX: ENOTDIR), so the make can fail here.
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      stat = lstatSync(dir);
    } catch (made) {
      throw new DataDirError(
        `the ${what} cannot be made (${(made as NodeJS.ErrnoException).code})`,
      );
    }
  }
  // lstat: a link to a folder fails here, so the check is of the folder itself.
  if (!stat.isDirectory()) throw new DataDirError(`the ${what} is not a folder`);
  // Windows has no owner or mode bits to read here; its profile folder's ACL is the guard.
  if (platform === 'win32') return;
  if (uid !== undefined && stat.uid !== uid) {
    throw new DataDirError(`the ${what} is not owned by this user`);
  }
  if ((stat.mode & 0o077) !== 0) {
    throw new DataDirError(`the ${what} is open to group or others (needs 0700)`);
  }
}
