// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The restore command: `POST /api/v1/library/restore/ {path}`, for the shell's main process only. It stops
// what holds the database, calls `restoreBackup` and answers; the shell then restarts the app, because every service
// still holds the closed handle. Any answer that is not a 4xx means "restart". Nothing here logs or returns a path.
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { HttpError } from '@imageprep/contract';
import type { Db } from '@imageprep/db';
import { requireMain, requireOrg, requireSession, type RouteModule } from '@imageprep/http';
import {
  BACKUP_BEFORE_RESTORE,
  BACKUP_PREFIX,
  BACKUP_SUFFIX,
  RestoreError,
  backupsDir,
  checkBackup,
  restoreBackup,
} from '@imageprep/storage';
import { BUILD_MIGRATIONS } from './migrations.js';

export interface RestoreDeps {
  dataDir: string;
  databasePath: string;
  /** Stops the backup timer, a backup in progress and the job queue: nothing but the app's `db` may hold the file. */
  stopWork: () => Promise<void>;
  log: (line: string) => void;
}

/** A backup this app wrote: its name, directly in the profile's backups folder (the only files a restore takes). */
export async function isOwnBackup(file: string, dataDir: string): Promise<boolean> {
  if (!path.isAbsolute(file)) return false;
  const name = path.basename(file);
  const prefix = [BACKUP_PREFIX, BACKUP_BEFORE_RESTORE].find((p) => name.startsWith(p));
  if (!prefix || !name.endsWith(BACKUP_SUFFIX)) return false;
  if (!/^\d{8}-\d{6}$/.test(name.slice(prefix.length, -BACKUP_SUFFIX.length))) return false;
  try {
    // Both resolved: the folder may be reached through a link (macOS `/tmp`, a moved home folder).
    return (await realpath(path.dirname(file))) === (await realpath(backupsDir(dataDir)));
  } catch {
    return false;
  }
}

const refusals = {
  not_a_file: new HttpError(400, 'not_a_backup', 'That is not a backup of this app.'),
  unsound: new HttpError(400, 'not_a_backup', 'That is not a sound backup of this app.'),
  newer: new HttpError(409, 'schema_too_new', 'The backup is from a newer version of the app.'),
  failed: new HttpError(500, 'restore_failed', 'The restore failed.'),
};

export function restoreRoutes(restore: RestoreDeps): RouteModule {
  // Once work is stopped there is no going back: a second restore is `busy` until the restart.
  let running = false;
  return (app, deps) => {
    const db: Db = deps.db;
    app.post(
      '/api/v1/library/restore/',
      { preHandler: [requireMain(), requireSession(deps), requireOrg(deps)] },
      async (request) => {
        const file = (request.body as { path?: unknown } | null)?.path;
        if (typeof file !== 'string' || !(await isOwnBackup(file, restore.dataDir))) {
          throw refusals.not_a_file;
        }
        if (running) throw new HttpError(409, 'busy', 'A restore is already running.');
        running = true;
        try {
          await checkBackup(file, BUILD_MIGRATIONS);
        } catch (error) {
          // Nothing was stopped: the app carries on.
          running = false;
          if (error instanceof RestoreError) throw refusals[error.code];
          throw error;
        }
        try {
          await restore.stopWork();
          await restoreBackup({
            backup: file,
            databasePath: restore.databasePath,
            dataDir: restore.dataDir,
            migrations: BUILD_MIGRATIONS,
            db,
          });
        } catch (error) {
          // `RestoreFailed`, or anything else after the work stopped: the shell restarts the app either way.
          const reopened = (error as { reopened?: Db | null }).reopened;
          await reopened?.destroy().catch(() => undefined);
          restore.log(`Restore failed: ${error instanceof Error ? error.name : 'error'}`);
          throw refusals.failed;
        }
        restore.log('A backup was restored; the app restarts');
        return { restored: true };
      },
    );
  };
}
