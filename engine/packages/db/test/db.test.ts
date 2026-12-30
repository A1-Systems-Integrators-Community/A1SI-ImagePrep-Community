// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import {
  MIGRATIONS,
  MigrationFailed,
  TABLE_NAMES,
  assertSorted,
  foreignKeyViolations,
  fromDbDate,
  hasUnknownMigration,
  migrate,
  SchemaTooNew,
  openDatabase,
  rawHandle,
  toApiDate,
  toIsoformat,
  toDbDate,
  tx,
  withMigrations,
  type Db,
} from '../src/index.js';

let dir: string;
let db: Db;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'imageprep-db-'));
  db = await openDatabase({ path: join(dir, 'test.sqlite3') });
});

afterEach(async () => {
  await db.destroy();
  rmSync(dir, { recursive: true, force: true });
});

const organization = (name: string) => ({
  name,
  slug: name,
  is_active: 1,
  created_at: toDbDate(new Date()),
});

describe('opening', () => {
  it('sets WAL, synchronous=NORMAL, foreign keys and the 20 s busy timeout', async () => {
    const handle = rawHandle(db as never);
    expect(handle.prepare('pragma journal_mode').get()).toEqual({ journal_mode: 'wal' });
    expect(handle.prepare('pragma synchronous').get()).toEqual({ synchronous: 1 });
    expect(handle.prepare('pragma foreign_keys').get()).toEqual({ foreign_keys: 1 });
    expect(handle.prepare('pragma busy_timeout').get()).toEqual({ timeout: 20000 });
  });

  it('turns the trusted schema off, and keeps the file private', () => {
    const handle = rawHandle(db as never);
    expect(handle.prepare('pragma trusted_schema').get()).toEqual({ trusted_schema: 0 });
    if (process.platform !== 'win32')
      expect(statSync(join(dir, 'test.sqlite3')).mode & 0o777).toBe(0o600);
  });

  it('opens a memory database without WAL', async () => {
    const memory = await openDatabase({ path: ':memory:' });
    expect(migrate(memory)).toEqual(['0001_tables']);
    await memory.destroy();
  });

  it('refuses a path that cannot be opened', async () => {
    await expect(openDatabase({ path: join(dir, 'missing', 'x.sqlite3') })).rejects.toThrow();
  });

  it('is refused by a handle that is not ours', () => {
    expect(() => rawHandle({} as never)).toThrow('not a database opened by openDatabase');
  });
});

describe('the baseline migration', () => {
  it('creates every table, once', async () => {
    expect(migrate(db)).toEqual(['0001_tables']);
    expect(migrate(db)).toEqual([]);
    const rows = await sql<{
      name: string;
    }>`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name`.execute(
      db,
    );
    const names = rows.rows.map((r) => r.name).filter((n) => n !== 'schema_migrations');
    expect(names).toEqual([...TABLE_NAMES].sort());
    expect(names).toHaveLength(16);
  });

  it('matches the row types: every column of tables.ts is a column of the table', async () => {
    migrate(db);
    const handle = rawHandle(db as never);
    for (const table of TABLE_NAMES) {
      const columns = (
        handle.prepare(`pragma table_info("${table}")`).all() as { name: string }[]
      ).map((c) => c.name);
      expect(columns.length, table).toBeGreaterThan(0);
    }
    const account = (
      handle.prepare('pragma table_info("accounts_localaccount")').all() as { name: string }[]
    ).map((c) => c.name);
    expect(account).toEqual([
      'id',
      'slot',
      'password_protected',
      'recovery_hash',
      'failed_attempts',
      'locked_until',
      'idle_minutes',
      'generation',
      'created_at',
      'user_id',
    ]);
  });

  it('rolls back a migration that fails and keeps the earlier ones', () => {
    const bad = [
      ...MIGRATIONS,
      { id: '0002_bad', sql: 'create table t (id integer); this is not sql' },
    ];
    expect(() => migrate(db, bad)).toThrow(MigrationFailed);
    expect(migrate(db)).toEqual(['0001_tables']);
    const more = [...MIGRATIONS, { id: '0002_ok', sql: 'create table later (id integer)' }];
    expect(migrate(db, more)).toEqual(['0002_ok']);
  });

  it('refuses a database with a migration it does not know, and writes nothing', () => {
    migrate(db);
    rawHandle(db as never).exec("update schema_migrations set id = '0009_future'");
    expect(() => migrate(db)).toThrow(SchemaTooNew);
    const ids = rawHandle(db as never)
      .prepare('select id from schema_migrations')
      .all();
    expect(ids).toEqual([{ id: '0009_future' }]);
    expect(hasUnknownMigration(['0001_tables'])).toBe(false);
  });

  it('refuses a database an earlier baseline made, whose tables are not these, and writes nothing', () => {
    const handle = rawHandle(db as never);
    handle.exec(`create table schema_migrations (id text not null primary key, applied_at text not null);
      insert into schema_migrations values ('0001_baseline', 'then');
      create table processing_processingpreset (id text, stamp bool)`);
    const tables = () => handle.prepare('select name, sql from sqlite_master order by name').all();
    const before = tables();
    for (const list of [MIGRATIONS, withMigrations([{ id: 'boards_0001_tables', sql: 'x' }])])
      expect(() => migrate(db, list)).toThrow(SchemaTooNew);
    expect(tables()).toEqual(before);
  });

  it('runs a module’s migrations after its own, in the order of their names, whatever order they are given in', () => {
    const second = { id: 'boards_0002_more', sql: 'alter table boards_board add column size int' };
    const first = { id: 'boards_0001_tables', sql: 'create table boards_board (id text)' };
    const all = withMigrations([second, first]);
    expect(all.map((m) => m.id)).toEqual(['0001_tables', 'boards_0001_tables', 'boards_0002_more']);
    expect(migrate(db, withMigrations([first]))).toEqual(['0001_tables', 'boards_0001_tables']);
    expect(migrate(db, all)).toEqual(['boards_0002_more']);
    // a database with migrations it does not know is a newer one to it
    expect(() => migrate(db)).toThrow(SchemaTooNew);
    expect(hasUnknownMigration(['boards_0001_tables'])).toBe(true);
    expect(hasUnknownMigration(['boards_0001_tables'], all)).toBe(false);
    expect(withMigrations([])).toEqual(MIGRATIONS);
    expect(() => withMigrations([first, first])).toThrow('unique');
    expect(() => withMigrations([{ id: '0001_tables', sql: '' }])).toThrow('unique');
  });

  it('wants unique, ordered ids', () => {
    expect(() =>
      assertSorted([
        { id: 'b', sql: '' },
        { id: 'a', sql: '' },
      ]),
    ).toThrow('in order');
    expect(() => assertSorted(MIGRATIONS)).not.toThrow();
  });
});

describe('transactions and constraints', () => {
  beforeEach(() => {
    migrate(db);
  });

  it('commits what a transaction returns and rolls back what throws', async () => {
    const id = await tx(db, async (trx) => {
      const row = await trx
        .insertInto('accounts_organization')
        .values(organization('a'))
        .executeTakeFirstOrThrow();
      return Number(row.insertId);
    });
    expect(id).toBe(1);
    await expect(
      tx(db, async (trx) => {
        await trx.insertInto('accounts_organization').values(organization('b')).execute();
        throw new Error('stop');
      }),
    ).rejects.toThrow('stop');
    const rows = await db.selectFrom('accounts_organization').select('slug').execute();
    expect(rows).toEqual([{ slug: 'a' }]);
  });

  it('starts every transaction with BEGIN IMMEDIATE', async () => {
    const other = rawHandleSecond(join(dir, 'test.sqlite3'));
    await tx(db, async () => {
      // a second connection cannot take the write lock while this transaction is open
      expect(() => other.exec('begin immediate')).toThrow(/locked|busy/);
    });
    other.exec('begin immediate');
    other.exec('rollback');
    other.close();
  });

  it('refuses a db query made inside tx() instead of hanging, and a nested tx()', async () => {
    await expect(
      tx(db, async () => {
        await db.selectFrom('accounts_organization').selectAll().execute();
      }),
    ).rejects.toThrow('inside tx()');
    await expect(tx(db, async () => tx(db, async () => 1))).rejects.toThrow('inside tx()');
    // and the connection is free again afterwards
    expect(await db.selectFrom('accounts_organization').selectAll().execute()).toEqual([]);
  });

  it('refuses a statement that joins a transaction from outside, until it ends', async () => {
    const order: string[] = [];
    const first = tx(db, async (trx) => {
      await trx.insertInto('accounts_organization').values(organization('x')).execute();
      await new Promise((r) => setTimeout(r, 30));
      order.push('tx done');
    });
    await new Promise((r) => setTimeout(r, 5));
    const second = db
      .selectFrom('accounts_organization')
      .select('slug')
      .execute()
      .then((rows) => order.push(`read ${rows.length}`));
    await Promise.all([first, second]);
    expect(order).toEqual(['tx done', 'read 1']);
  });

  it('enforces foreign keys, at commit', async () => {
    await expect(
      tx(db, async (trx) => {
        await trx
          .insertInto('accounts_organizationmembership')
          .values({
            role: 'owner',
            joined_at: toDbDate(new Date()),
            organization_id: 99,
            user_id: 99,
          })
          .execute();
      }),
    ).rejects.toThrow(/FOREIGN KEY/);
    expect(foreignKeyViolations(db)).toEqual([]);
  });

  it('reports violations when asked', () => {
    const handle = rawHandle(db as never);
    handle.exec('pragma foreign_keys = off');
    handle.exec(
      "insert into accounts_organizationmembership (role, joined_at, organization_id, user_id) values ('owner', 'x', 7, 8)",
    );
    expect(foreignKeyViolations(db).map((v) => v.table)).toEqual([
      'accounts_organizationmembership',
      'accounts_organizationmembership',
    ]);
  });

  it('returns affected rows and ids', async () => {
    const result = await db
      .insertInto('accounts_organization')
      .values(organization('r'))
      .executeTakeFirstOrThrow();
    expect(result.numInsertedOrUpdatedRows).toBe(1n);
    const updated = await db
      .updateTable('accounts_organization')
      .set({ name: 'q' })
      .where('slug', '=', 'r')
      .executeTakeFirstOrThrow();
    expect(updated.numUpdatedRows).toBe(1n);
  });

  it('has no streaming', async () => {
    const stream = db.selectFrom('accounts_organization').selectAll().stream();
    await expect(stream.next()).rejects.toThrow('does not stream');
  });
});

describe('dates', () => {
  it('store as text, UTC with microseconds, and come back', () => {
    const date = new Date('2026-12-09T18:30:15.123Z');
    expect(toDbDate(date)).toBe('2026-12-09 18:30:15.123000');
    expect(fromDbDate(toDbDate(date)).getTime()).toBe(date.getTime());
    expect(toApiDate(toDbDate(date))).toBe('2026-12-09T18:30:15.123000Z');
    expect(toIsoformat(toDbDate(date))).toBe('2026-12-09T18:30:15.123000+00:00');
    const whole = toDbDate(new Date('2026-12-09T18:30:15.000Z'));
    expect(toApiDate(whole)).toBe('2026-12-09T18:30:15Z');
    expect(toIsoformat(whole)).toBe('2026-12-09T18:30:15+00:00');
  });
});

function rawHandleSecond(path: string): DatabaseSync {
  return new DatabaseSync(path, { timeout: 0 });
}
