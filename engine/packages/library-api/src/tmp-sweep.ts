// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `<data dir>/tmp` holds bundle scratch files (`bundle-*`), which a crash leaves there;
// the library's own sweep covers only the library root, so this one runs when the routes are registered.
import { lstat, readdir, unlink } from 'node:fs/promises';
import path from 'node:path';

const TMP_PREFIX = 'bundle-';
/** A file younger than this may belong to a request in flight and is left alone. */
export const TMP_GRACE_MS = 60_000;

/** Removes old `bundle-*` regular files. Entries are `lstat`ed and anything that is not a plain file
 *  (a link, a folder) is left, never followed. Returns how many were removed. */
export async function sweepTmp(
  dir: string,
  now = Date.now(),
  graceMs = TMP_GRACE_MS,
): Promise<number> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!name.startsWith(TMP_PREFIX)) continue;
    const file = path.join(dir, name);
    try {
      const info = await lstat(file);
      if (!info.isFile() || now - info.mtimeMs < graceMs) continue;
      await unlink(file);
      removed += 1;
    } catch {
      // gone already, or not ours to remove
    }
  }
  return removed;
}
