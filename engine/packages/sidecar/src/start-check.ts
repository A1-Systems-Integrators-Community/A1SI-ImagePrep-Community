// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What is settled before the database is opened for writing, and the exit code a start ends with when the database is why.
import { stat } from 'node:fs/promises';
import {
  MigrationFailed,
  SchemaTooNew,
  appliedMigrations,
  hasUnknownMigration,
  isDamagedDatabase,
  isSound,
} from '@imageprep/db';
import { BackupUnsound, backupsDir, hasRestorable, takeAtStart } from '@imageprep/storage';
import type { StartStep } from './app.js';
import { DataDirError } from './data-dir.js';
import { EXIT, type ExitCode } from './exit.js';
import { BUILD_MIGRATIONS } from './migrations.js';

/** A migration is to run and the backup before it failed: the start stops with the database as it was. */
export class BackupRequired extends Error {
  constructor(options: { cause: unknown }) {
    super('no backup could be taken before the database upgrade', options);
    this.name = 'BackupRequired';
  }
}

/** The database is damaged, or gone while there are backups of it: nothing is written and nothing pruned. */
export class DatabaseUnusable extends Error {
  constructor(readonly reason: 'damaged' | 'missing') {
    super(`the database is ${reason}`);
    this.name = 'DatabaseUnusable';
  }
}

const sizeOf = (file: string) =>
  stat(file).then(
    (s) => s.size,
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    },
  );

/**
 * Reads the database without writing to it, then takes the start's backup. Three databases stop the start, left exactly
 * as they are and before a backup could prune anything: one gone (missing or empty) while there are backups, which a
 * blank profile's backups would push out; a newer version's (`SchemaTooNew`, before WAL is set); and a damaged one
 * (`quick_check` reads every page, those the start never touches included). A migration runs only after a backup: with
 * one to run, a failed backup ends the start; with none, it is logged and the app starts.
 */
export async function checkAndBackUp(options: {
  databasePath: string;
  dataDir: string;
  log: (line: string) => void;
  onStep?: (step: StartStep) => void;
}): Promise<void> {
  const { databasePath, dataDir } = options;
  if ((await sizeOf(databasePath)) === 0) {
    if (await hasRestorable(backupsDir(dataDir))) throw new DatabaseUnusable('missing');
    options.onStep?.('opening');
    return; // a new profile
  }
  const applied = appliedMigrations(databasePath); // a file SQLite cannot read throws here
  if (applied && hasUnknownMigration(applied, BUILD_MIGRATIONS)) throw new SchemaTooNew();
  options.onStep?.('checking');
  if (!(await isSound(databasePath, 'quick_check'))) throw new DatabaseUnusable('damaged');
  const pending = BUILD_MIGRATIONS.some((m) => !applied?.includes(m.id));
  try {
    options.onStep?.('backing_up');
    await takeAtStart({ databasePath, dataDir, migrations: BUILD_MIGRATIONS });
  } catch (error) {
    options.log(`Start backup failed: ${error instanceof Error ? error.name : 'error'}`);
    if (pending && (isDamagedDatabase(error) || error instanceof BackupUnsound)) throw error;
    if (pending) throw new BackupRequired({ cause: error });
  }
  // What is left takes a moment, or as long as the upgrade does: the shell gives up on the first, never on the second
  options.onStep?.(pending ? 'upgrading' : 'opening');
}

/** The exit code for a start that the database or the shared folder stopped; null for anything else. The shell words these. */
export function startExitCode(error: unknown): ExitCode | null {
  if (error instanceof DataDirError) return EXIT.dataDir;
  if (error instanceof SchemaTooNew) return EXIT.databaseNewer;
  if (error instanceof BackupRequired) return EXIT.backupFailed;
  if (error instanceof MigrationFailed) return EXIT.migrationFailed;
  if (
    error instanceof DatabaseUnusable ||
    error instanceof BackupUnsound ||
    isDamagedDatabase(error)
  )
    return EXIT.databaseDamaged;
  return null;
}
