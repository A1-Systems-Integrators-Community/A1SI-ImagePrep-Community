// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Opening the database: WAL, synchronous=NORMAL, foreign keys on (and checked), a 20 s busy timeout, one connection.
import type { DatabaseSync } from 'node:sqlite';
import { Kysely, sql } from 'kysely';
import { chmodSync } from 'node:fs';
import {
  inTransaction,
  sqliteDialect,
  registerHandle,
  rawHandle,
  type SqliteOptions,
} from './dialect.js';
import type { Database } from './tables.js';

export type Db = Kysely<Database>;

export const BUSY_TIMEOUT_MS = 20_000;

export interface OpenOptions {
  /** A file path, or `:memory:` (tests; WAL does not apply). */
  path: string;
  busyTimeoutMs?: number;
  /** Only the concurrency gate's negative control passes `DEFERRED`. */
  transactionMode?: SqliteOptions['transactionMode'];
}

/** Opens (creating it if needed) the one connection of this process. Call `migrate` next. */
export async function openDatabase(options: OpenOptions): Promise<Db> {
  let opened: DatabaseSync | undefined;
  const dialect = sqliteDialect(
    {
      path: options.path,
      busyTimeoutMs: options.busyTimeoutMs ?? BUSY_TIMEOUT_MS,
      transactionMode: options.transactionMode,
    },
    (handle) => {
      handle.exec('pragma foreign_keys = on');
      handle.exec('pragma trusted_schema = off');
      if (options.path !== ':memory:') {
        // A filesystem that cannot do WAL (a network share) stays in DELETE mode without an error: check the answer.
        const mode = handle.prepare('pragma journal_mode = wal').get() as { journal_mode: string };
        if (mode.journal_mode !== 'wal') {
          handle.close();
          throw new Error(
            `the database cannot use WAL here (journal_mode is ${mode.journal_mode})`,
          );
        }
        // The library is the user's: the database is for this account only (Windows has no such mode bits).
        if (process.platform !== 'win32') chmodSync(options.path, 0o600);
      }
      handle.exec('pragma synchronous = normal');
      opened = handle;
    },
  );
  const db = new Kysely<Database>({ dialect });
  // Force the driver's init now: a bad path fails here, and the handle is known.
  await sql`select 1`.execute(db);
  registerHandle(db, opened!);
  assertForeignKeysOn(db);
  return db;
}

const rawHandleOf = (db: Db) => rawHandle(db as unknown as Kysely<never>);

/** `foreign_keys` is a per-connection PRAGMA that silently does nothing when SQLite was built without them. */
export function assertForeignKeysOn(db: Db): void {
  const rows = rawHandleOf(db).prepare('pragma foreign_keys').all() as { foreign_keys: number }[];
  if (rows[0]?.foreign_keys !== 1) throw new Error('SQLite foreign key enforcement is off');
}

/** Rows that break a foreign key, as `table.rowid -> parent`; empty when the database is sound. */
export function foreignKeyViolations(db: Db): { table: string; rowid: number; parent: string }[] {
  const rows = rawHandleOf(db).prepare('pragma foreign_key_check').all() as {
    table: string;
    rowid: number;
    parent: string;
  }[];
  return rows.map((r) => ({ table: r.table, rowid: r.rowid, parent: r.parent }));
}

/** Runs `fn` in one write transaction: `BEGIN IMMEDIATE`, committed on return, rolled back on a throw. */
export function tx<T>(db: Db, fn: (trx: Kysely<Database>) => Promise<T>): Promise<T> {
  return db.transaction().execute((trx) => inTransaction.run(true, () => fn(trx)));
}

/** Datetimes are text, `YYYY-MM-DD HH:MM:SS.ffffff` in UTC (fixed width, so text order is time order). */
export function toDbDate(date: Date): string {
  return `${date.toISOString().slice(0, 23).replace('T', ' ')}000`;
}

export function fromDbDate(text: string): Date {
  return new Date(`${text.replace(' ', 'T')}Z`);
}

const isoText = (text: string): string => text.replace(' ', 'T').replace(/\.000000$/, '');

/** The API's datetime: ISO 8601, the fraction only when it is not zero, and a `Z`. */
export function toApiDate(text: string): string {
  return `${isoText(text)}Z`;
}

/** The datetime the local session endpoints send: ISO 8601 with `+00:00`, no `Z`, the fraction only when not zero. */
export function toIsoformat(text: string): string {
  return `${isoText(text)}+00:00`;
}
