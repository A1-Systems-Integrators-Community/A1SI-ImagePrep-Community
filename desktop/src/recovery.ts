// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The dialog when the engine gave up: try again, quit, or (when the database is why) restore a backup with the engine
 * stopped. Main's alone: no IPC channel and no page command leads here.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Dialogs } from './bridge/handlers';
import { crashMessage, offersRestore, restoreFailure } from './crash';

export interface RecoveryDeps {
  dialogs: Pick<Dialogs, 'engineFailed' | 'pickBackup' | 'confirmRestore'>;
  /** `<data dir>/backups`: the only folder a backup is taken from. */
  backupsDir: string;
  /** Runs the sidecar's restore mode for a file name in that folder; its exit code, or null. */
  restore: (name: string) => Promise<number | null>;
  /** Starts the engine again. */
  retry: () => void;
  quit: () => void;
}

/** Whether `file` is directly in `folder`, both resolved: only its name goes to the sidecar. */
function directlyIn(file: string, folder: string): boolean {
  try {
    return fs.realpathSync(path.dirname(file)) === fs.realpathSync(folder);
  } catch {
    return false;
  }
}

export async function recover(exitCode: number | null, deps: RecoveryDeps): Promise<void> {
  const canRestore = offersRestore(exitCode);
  let message = crashMessage(exitCode);
  for (;;) {
    const choice = await deps.dialogs.engineFailed(message, canRestore);
    if (choice === 'retry') return deps.retry();
    if (choice !== 'restore' || !canRestore) return deps.quit();
    message = crashMessage(exitCode);
    const file = await deps.dialogs.pickBackup(deps.backupsDir);
    if (file === null) continue;
    if (!directlyIn(file, deps.backupsDir)) {
      message = `${restoreFailure(null, false)}\n\n${message}`;
      continue;
    }
    const name = path.basename(file);
    if (!(await deps.dialogs.confirmRestore(name))) continue;
    const code = await deps.restore(name);
    if (code === 0) return deps.retry();
    message = `${restoreFailure(code, true)}\n\n${message}`;
  }
}
