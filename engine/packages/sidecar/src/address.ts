// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Where the engine listens for the shell: a socket file in a folder only this user can open (macOS, Linux) or a named
 * pipe (Windows; by its default rights an account that is no administrator's may open it to read, never to write, so it can ask
 * nothing). No network port: no web page and no firewall has any part in it. The name is random, and the launch token is still what
 * opens the gate.
 */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, statSync, utimesSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface Address {
  path: string;
  /**
   * Marks it as in use, once an hour: systems clear out temporary folders by the age of what is in them (macOS after some
   * days), and connecting to a socket makes it no younger. Throws when it is gone: nobody could come in any more.
   */
  refresh(): void;
  /** Removes what was made for it on the disk. */
  dispose(): void;
}

/** The longest socket path the system takes, its end included in neither: 104 bytes on macOS, 108 on Linux. */
export const MAX_SOCKET_PATH = 103;

/**
 * Whether nobody else could put a folder of theirs in the place of ours: each folder on the way to it is root's or this
 * user's, and others may not write there, or may touch only what is their own (the sticky bit, as `/tmp` has).
 */
function trusted(folder: string, uid: number | undefined): boolean {
  const { mode, uid: owner } = statSync(folder);
  if (uid !== undefined && owner !== 0 && owner !== uid) return false;
  if ((mode & 0o022) !== 0 && (mode & 0o1000) === 0) return false;
  const above = path.dirname(folder);
  return above === folder || trusted(above, uid);
}

export function privateAddress(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): Address {
  if (platform === 'win32') {
    return {
      path: `\\\\.\\pipe\\imageprep-${randomBytes(16).toString('hex')}`,
      refresh: () => {},
      dispose: () => {},
    };
  }
  // Linux's runtime folder is this user's own and in memory; a long TMPDIR leaves no room for a socket's name.
  const runtime = platform === 'linux' ? env.XDG_RUNTIME_DIR : undefined;
  let failure: unknown = new Error('no folder for the socket');
  for (const named of [runtime, os.tmpdir(), '/tmp']) {
    if (!named || !path.isAbsolute(named)) continue;
    try {
      // Where it really is: a link on the way could be turned to another place later
      const base = realpathSync(named);
      if (Buffer.byteLength(path.join(base, 'imageprep-XXXXXX', 'engine')) > MAX_SOCKET_PATH)
        continue;
      if (!trusted(base, process.getuid?.())) continue;
      const folder = mkdtempSync(path.join(base, 'imageprep-')); // 0700
      const socket = path.join(folder, 'engine');
      return {
        path: socket,
        refresh: () => {
          const now = new Date();
          for (const kept of [folder, socket]) utimesSync(kept, now, now);
        },
        dispose: () => rmSync(folder, { recursive: true, force: true }),
      };
    } catch (error) {
      failure = error;
    }
  }
  throw failure;
}
