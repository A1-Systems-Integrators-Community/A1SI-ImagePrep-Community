// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A forward-only migrator: a `schema_migrations` table, each migration applied once, in order, in one write
// transaction. There is no down migration.
import type { Kysely } from 'kysely';
import { rawHandle } from './dialect.js';
import type { Db } from './database.js';
import { BASELINE_SQL } from './migrations/baseline.js';
import { isDamagedDatabase, SchemaTooNew } from './schema.js';

export interface Migration {
  /** Sortable and unique, `0001_name`; a module's starts with the module's name, so it comes after all of the engine's. */
  id: string;
  sql: string;
}

/**
 * The engine's own. A baseline whose tables change gets another id: a database, or a backup, that the old one made then reads
 * as a newer version's and is refused before anything is written. There is no way from one to the other, and with the same id
 * it would pass for a database of this version until a statement failed on it.
 */
export const MIGRATIONS: readonly Migration[] = [{ id: '0001_tables', sql: BASELINE_SQL }];

/** The engine's migrations and the modules', in the order they are applied. */
export function withMigrations(more: readonly Migration[]): readonly Migration[] {
  const all = [...MIGRATIONS, ...[...more].sort((a, b) => (a.id < b.id ? -1 : 1))];
  assertSorted(all);
  return all;
}

/** A migration's own statements failed: it was rolled back and the database is as it was. */
export class MigrationFailed extends Error {
  constructor(
    readonly migration: string,
    options: { cause: unknown },
  ) {
    super(`migration ${migration} failed`, options);
    this.name = 'MigrationFailed';
  }
}

/** Whether `applied` holds an id that `migrations` does not: a count would miss a newer database with as many. */
export function hasUnknownMigration(
  applied: Iterable<string>,
  migrations: readonly Migration[] = MIGRATIONS,
): boolean {
  const known = new Set(migrations.map((m) => m.id));
  return [...applied].some((id) => !known.has(id));
}

/** Applies what is missing; returns the ids it applied. Another process doing the same waits on the write lock. A
 *  database with a migration that is not in the list is `SchemaTooNew`, and nothing is written. */
export function migrate(db: Db, migrations: readonly Migration[] = MIGRATIONS): string[] {
  assertSorted(migrations);
  const handle = rawHandle(db as unknown as Kysely<never>);
  const applied: string[] = [];
  handle.exec('begin immediate');
  try {
    handle.exec(
      'create table if not exists schema_migrations (id text not null primary key, applied_at text not null)',
    );
    const done = new Set(
      (handle.prepare('select id from schema_migrations').all() as { id: string }[]).map(
        (r) => r.id,
      ),
    );
    if (hasUnknownMigration(done, migrations)) throw new SchemaTooNew();
    for (const m of migrations) {
      if (done.has(m.id)) continue;
      try {
        handle.exec(m.sql);
        handle
          .prepare('insert into schema_migrations (id, applied_at) values (?, ?)')
          .run(m.id, new Date().toISOString());
      } catch (error) {
        // a damaged file says so itself
        if (isDamagedDatabase(error)) throw error;
        throw new MigrationFailed(m.id, { cause: error });
      }
      applied.push(m.id);
    }
    handle.exec('commit');
  } catch (error) {
    handle.exec('rollback');
    throw error;
  }
  return applied;
}

export function assertSorted(migrations: readonly Migration[]): void {
  for (let i = 1; i < migrations.length; i++) {
    if (migrations[i - 1]!.id >= migrations[i]!.id) {
      throw new Error(`migrations must be unique and in order: ${migrations[i]!.id}`);
    }
  }
}
