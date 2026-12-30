// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Reading a database file before anything writes to it.
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { appliedMigrations, isDamagedDatabase, isSound } from '../src/index.js';

/** Whether each thread started here has ended, in order. */
const threads = vi.hoisted(() => ({ ended: [] as boolean[] }));
vi.mock('node:worker_threads', async (original) => {
  const real = await original<typeof import('node:worker_threads')>();
  class Worker extends real.Worker {
    constructor(...args: ConstructorParameters<typeof real.Worker>) {
      super(...args);
      const at = threads.ended.push(false) - 1;
      this.once('exit', () => (threads.ended[at] = true));
    }
  }
  return { ...real, Worker };
});

const folder = () => mkdtempSync(path.join(tmpdir(), 'schema-'));

describe('appliedMigrations', () => {
  it('reads the ids and changes nothing', () => {
    const dir = folder();
    const file = path.join(dir, 'a.sqlite3');
    const h = new DatabaseSync(file);
    h.exec(
      "create table schema_migrations (id text primary key); insert into schema_migrations values ('0002_b'), ('0001_a')",
    );
    h.close();
    const before = readFileSync(file);
    expect(appliedMigrations(file)).toEqual(['0001_a', '0002_b']);
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(readdirSync(dir)).toEqual(['a.sqlite3']);
  });

  it('is null without the table, and a view by its name is not the table', () => {
    const file = path.join(folder(), 'a.sqlite3');
    const h = new DatabaseSync(file);
    h.exec("create view schema_migrations as select 'x' as id");
    h.close();
    expect(appliedMigrations(file)).toBeNull();
  });

  it('a missing file is an error and is not created', () => {
    const dir = folder();
    expect(() => appliedMigrations(path.join(dir, 'none'))).toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('a file that is not a database is damaged; other failures are not', () => {
    const file = path.join(folder(), 'junk');
    writeFileSync(file, Buffer.alloc(8192, 3));
    let thrown: unknown;
    try {
      appliedMigrations(file);
    } catch (error) {
      thrown = error;
    }
    expect(isDamagedDatabase(thrown)).toBe(true);
    expect(isDamagedDatabase({ errcode: 267 })).toBe(true); // an extended SQLITE_CORRUPT
    expect(isDamagedDatabase({ errcode: 5 })).toBe(false);
    expect(isDamagedDatabase(new Error('x'))).toBe(false);
    expect(isDamagedDatabase(null)).toBe(false);
  });
});

describe('isSound', () => {
  // Windows refuses to rename or replace a file that is open: a backup, and the database a restore puts back, are renamed
  // right after this answers.
  it('answers once its thread has ended, so nothing here holds the file any more', async () => {
    const dir = folder();
    const file = path.join(dir, 'a.sqlite3');
    const h = new DatabaseSync(file);
    h.exec('create table t (a)');
    h.close();
    const junk = path.join(dir, 'junk');
    writeFileSync(junk, Buffer.alloc(8192, 3));
    threads.ended.length = 0;
    expect(await isSound(file, 'integrity_check')).toBe(true);
    expect(threads.ended).toEqual([true]);
    expect(await isSound(junk, 'quick_check')).toBe(false);
    expect(threads.ended).toEqual([true, true]);
    await expect(isSound(path.join(dir, 'none'), 'quick_check')).rejects.toThrow();
    expect(threads.ended).toEqual([true, true, true]);
  });
});
