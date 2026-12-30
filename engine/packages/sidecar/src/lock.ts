// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * One engine per data folder. The operating system holds the lock (SQLite's exclusive lock on `library.lock`, an empty
 * file), so it ends with the process whatever ended it: a crash or a power cut leaves nothing behind that a later start
 * could mistake for a running engine. The file itself stays; it means nothing. The shell asks the same way
 * (`desktop/src/profiles.ts`).
 */
import { chmodSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export const LOCK_FILE = 'library.lock';

export class LockBusyError extends Error {}

const SQLITE_BUSY = 5;

/** Takes the lock now, or throws `LockBusyError`. Returns what releases it. */
export function acquireLock(file: string): () => void {
  const handle = new DatabaseSync(file, { timeout: 0 });
  try {
    handle.exec('begin exclusive');
  } catch (error) {
    handle.close();
    if (((error as { errcode?: number }).errcode ?? 0) % 256 === SQLITE_BUSY)
      throw new LockBusyError('another engine already uses this data folder');
    throw error;
  }
  try {
    chmodSync(file, 0o600);
  } catch {
    // the folder is private already
  }
  return () => {
    if (handle.isOpen) handle.close();
  };
}

/**
 * The same, waiting a moment for an engine that is on its way out (the app started again right after it was closed).
 * `waiting` is called once, when there is something to wait for.
 */
export async function lockWithin(
  file: string,
  options: { ms: number; stopped: () => boolean; waiting?: () => void },
): Promise<() => void> {
  const end = Date.now() + options.ms;
  for (let first = true; ; first = false) {
    try {
      return acquireLock(file);
    } catch (error) {
      if (!(error instanceof LockBusyError) || Date.now() >= end || options.stopped()) throw error;
    }
    if (first) options.waiting?.();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
