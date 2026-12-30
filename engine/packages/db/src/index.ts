// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// @imageprep/db: the package's only public surface.
export {
  openDatabase,
  tx,
  toDbDate,
  fromDbDate,
  toApiDate,
  toIsoformat,
  foreignKeyViolations,
  assertForeignKeysOn,
  BUSY_TIMEOUT_MS,
} from './database.js';
export type { Db, OpenOptions } from './database.js';
export {
  migrate,
  MIGRATIONS,
  MigrationFailed,
  assertSorted,
  hasUnknownMigration,
  withMigrations,
} from './migrate.js';
export { SchemaTooNew, appliedMigrations, isDamagedDatabase, isSound } from './schema.js';
export type { Migration } from './migrate.js';
export { rawHandle } from './dialect.js';
export * from './tables.js';
export type { Selectable, Insertable, Updateable } from 'kysely';
