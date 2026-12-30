// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Restore with the engine stopped: `sidecar.mjs --data-dir <absolute> --restore`, one line `{"backup": "<file name>"}`
// on stdin. For the shell's crash dialog, when the database is why the engine cannot start. It holds the library's lock
// throughout, takes only a backup this app named, directly in `backups/`, and touches the database and nothing else: no
// secrets, no library. There is no listener and no token. Nothing here logs a path.
import path from 'node:path';
import type { Readable } from 'node:stream';
import { DATABASE_FILE } from '@imageprep/http';
import { RestoreError, RestoreFailed, backupsDir, restoreBackup } from '@imageprep/storage';
import { DataDirError, ensurePrivate } from './data-dir.js';
import { EXIT, type ExitCode } from './exit.js';
import { readHandshakeLine } from './handshake.js';
import { acquireLock, LOCK_FILE, LockBusyError } from './lock.js';
import { BUILD_MIGRATIONS } from './migrations.js';
import { isOwnBackup } from './restore.js';

export interface RestoreModeDeps {
  stdin: Readable;
  log: (line: string) => void;
  handshakeTimeoutMs?: number;
}

/** The backup's file name from the line, or null: an object with that one string and nothing else. */
export function parseRequest(line: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const { backup, ...rest } = parsed as Record<string, unknown>;
  if (Object.keys(rest).length > 0 || typeof backup !== 'string') return null;
  return backup;
}

export async function restoreMode(
  argv: readonly string[],
  deps: RestoreModeDeps,
): Promise<ExitCode> {
  const fail = (code: ExitCode, message: string): ExitCode => {
    deps.log(`sidecar: ${message}`);
    return code;
  };
  const [flag, dataDir, mode] = argv;
  if (argv.length !== 3 || flag !== '--data-dir' || mode !== '--restore')
    return fail(EXIT.usage, 'usage: sidecar --data-dir <absolute path> --restore');
  if (!path.isAbsolute(dataDir!)) return fail(EXIT.usage, 'the data folder must be absolute');

  let name: string | null;
  try {
    name = parseRequest(await readHandshakeLine(deps.stdin, deps.handshakeTimeoutMs));
  } catch {
    name = null;
  }
  if (name === null) return fail(EXIT.handshake, 'the restore request was refused');

  try {
    ensurePrivate(dataDir!);
  } catch (error) {
    if (error instanceof DataDirError) return fail(EXIT.dataDir, error.message);
    throw error;
  }
  let release: () => void;
  try {
    release = acquireLock(path.join(dataDir!, LOCK_FILE));
  } catch (error) {
    if (error instanceof LockBusyError) return fail(EXIT.inUse, error.message);
    throw error;
  }
  try {
    const backup = path.join(backupsDir(dataDir!), name);
    if (path.basename(name) !== name || !(await isOwnBackup(backup, dataDir!)))
      return fail(EXIT.restoreRefused, 'that is not a backup of this app');
    // Opens and migrates the restored copy before it replaces the database.
    await restoreBackup({
      backup,
      databasePath: path.join(dataDir!, DATABASE_FILE),
      migrations: BUILD_MIGRATIONS,
      dataDir: dataDir!,
    });
  } catch (error) {
    if (error instanceof RestoreError && !(error instanceof RestoreFailed)) {
      const code = error.code === 'newer' ? EXIT.databaseNewer : EXIT.restoreRefused;
      return fail(code, error.message);
    }
    const cause = (error as Error).cause;
    return fail(
      EXIT.died,
      `the restore failed: ${cause instanceof Error ? cause.name : (error as Error).name}`,
    );
  } finally {
    release();
  }
  deps.log('sidecar: a backup was restored');
  return EXIT.stopped;
}
