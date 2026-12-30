// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Backups: the start and daily rules, restore.
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  truncateSync,
  utimesSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  MIGRATIONS,
  appliedMigrations,
  migrate,
  openDatabase,
  rawHandle,
  withMigrations,
  type Db,
} from '@imageprep/db';
import * as storage from '../src/index.js';
import {
  BackupUnsound,
  RestoreError,
  RestoreFailed,
  backupsDir,
  existingBackups,
  newestAgeSeconds,
  takeBackup,
  takeIfDue,
} from '../src/index.js';

// With the engine's own migrations, unless a test gives others
type Own<T> = Omit<T, 'migrations'> & { migrations?: typeof MIGRATIONS };
const takeAtStart = (options: Own<Parameters<typeof storage.takeAtStart>[0]>) =>
  storage.takeAtStart({ migrations: MIGRATIONS, ...options });
const restoreBackup = (options: Own<Parameters<typeof storage.restoreBackup>[0]>) =>
  storage.restoreBackup({ migrations: MIGRATIONS, ...options });
const checkBackup = (backup: string, migrations = MIGRATIONS) =>
  storage.checkBackup(backup, migrations);

const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n));
const posix = process.platform !== 'win32';

async function setup(label = 'original') {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'bk-'));
  const databasePath = path.join(dataDir, 'imageprep.sqlite3');
  const db = await openDatabase({ path: databasePath });
  migrate(db);
  await db
    .insertInto('accounts_organization')
    .values({ name: label, slug: label, is_active: 1, created_at: '2026-01-01 00:00:00.000000' })
    .execute();
  return { dataDir, databasePath, db };
}

const orgName = (file: string) => {
  const h = new DatabaseSync(file, { readOnly: true });
  try {
    return (h.prepare('select name from accounts_organization').get() as { name: string }).name;
  } finally {
    h.close();
  }
};

const age = (file: string, seconds: number) => {
  const t = new Date(Date.now() - seconds * 1000);
  utimesSync(file, t, t);
};

describe('backup', () => {
  it('is a consistent private copy', async () => {
    const { dataDir, databasePath, db } = await setup();
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    expect(path.basename(saved)).toBe('imageprep-20260101-000000.sqlite3');
    expect(orgName(saved)).toBe('original');
    if (posix) {
      expect(statSync(saved).mode & 0o777).toBe(0o600);
      expect(statSync(backupsDir(dataDir)).mode & 0o777).toBe(0o700);
    }
    await db.destroy();
  });

  it('keeps the last three', async () => {
    const { dataDir, databasePath, db } = await setup();
    for (let n = 0; n < 5; n++) await takeBackup({ databasePath, dataDir, now: at(n) });
    expect((await existingBackups(backupsDir(dataDir))).map((p) => path.basename(p))).toEqual(
      [2, 3, 4].map((n) => `imageprep-20260101-00000${n}.sqlite3`),
    );
    await db.destroy();
  });

  it('never copies a transaction the app has open (a separate read-only connection)', async () => {
    const { dataDir, databasePath, db } = await setup();
    const live = rawHandle(db as never);
    live.exec('begin immediate');
    live.prepare('update accounts_organization set name = ?').run('uncommitted');
    try {
      const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
      expect(orgName(saved)).toBe('original');
    } finally {
      live.exec('rollback');
    }
    await db.destroy();
  });

  it('a failed copy leaves nothing', async () => {
    const { dataDir, databasePath, db } = await setup();
    mkdirSync(backupsDir(dataDir));
    mkdirSync(path.join(backupsDir(dataDir), 'imageprep-20260101-000000.sqlite3')); // the target name is a folder
    await expect(takeBackup({ databasePath, dataDir, now: at(0) })).rejects.toThrow();
    expect(readdirSync(backupsDir(dataDir)).filter((n) => n.endsWith('.part'))).toEqual([]);
    await db.destroy();
  });

  it('prunes leftovers and old before-restore copies', async () => {
    const { dataDir, databasePath, db } = await setup();
    const folder = backupsDir(dataDir);
    mkdirSync(folder);
    for (let n = 0; n < 5; n++)
      writeFileSync(path.join(folder, `before-restore-2026010${n}-000000.sqlite3`), 'x');
    const leftover = path.join(folder, '.imageprep-20250101-000000.sqlite3.part');
    writeFileSync(leftover, 'x');
    await takeBackup({ databasePath, dataDir, now: at(0) });
    expect(readdirSync(folder).filter((n) => n.startsWith('before-'))).toEqual(
      [2, 3, 4].map((n) => `before-restore-2026010${n}-000000.sqlite3`),
    );
    expect(existsSync(leftover)).toBe(false);
    await db.destroy();
  });

  it('a folder named with URI characters', async () => {
    const base = mkdtempSync(path.join(tmpdir(), 'bk-'));
    // `#` and `%` (and `?` where the OS allows it in a name: not Windows) would split or decode a `file:` URI
    const dataDir = path.join(base, process.platform === 'win32' ? 'a#b%20c%d' : 'a?b#c%20d%');
    mkdirSync(dataDir);
    const databasePath = path.join(dataDir, 'db.sqlite3');
    const db = await openDatabase({ path: databasePath });
    migrate(db);
    const saved = await takeAtStart({ databasePath, dataDir, now: at(0) });
    expect(saved).not.toBeNull();
    // the open handle goes in, so it is closed before the files move (Windows cannot replace an open file)
    await restoreBackup({ backup: saved!, databasePath, dataDir, now: at(1), db });
  });
});

describe('the start and the daily backup', () => {
  it('no database yet means no backup', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'bk-'));
    expect(await takeAtStart({ databasePath: path.join(dataDir, 'none'), dataDir })).toBeNull();
    writeFileSync(path.join(dataDir, 'empty'), '');
    expect(await takeAtStart({ databasePath: path.join(dataDir, 'empty'), dataDir })).toBeNull();
    expect(await newestAgeSeconds(backupsDir(dataDir))).toBeNull();
  });

  it('a start within the hour adds none, a later one does', async () => {
    const { dataDir, databasePath, db } = await setup();
    const first = await takeAtStart({ databasePath, dataDir, now: at(0) });
    expect(first).not.toBeNull();
    expect(
      await takeAtStart({ databasePath, dataDir, now: new Date(Date.now() + 1000) }),
    ).toBeNull();
    age(first!, 2 * 3600);
    expect(await takeAtStart({ databasePath, dataDir, now: new Date() })).not.toBeNull();
    await db.destroy();
  });

  it('a start at a new schema backs up even within the hour', async () => {
    const { dataDir, databasePath, db } = await setup();
    const first = await takeAtStart({ databasePath, dataDir, now: at(0) });
    const h = new DatabaseSync(first!);
    h.exec("insert into schema_migrations (id, applied_at) values ('0000_extra', 'x')");
    h.close();
    expect(MIGRATIONS.length).toBeGreaterThan(0);
    expect(await takeAtStart({ databasePath, dataDir, now: at(5) })).not.toBeNull();
    // a backup with no schema_migrations table counts as an unknown schema
    const foreign = new DatabaseSync(
      path.join(backupsDir(dataDir), 'imageprep-20260101-000099.sqlite3'),
    );
    foreign.exec('create table t (x)');
    foreign.close();
    expect(await takeAtStart({ databasePath, dataDir, now: at(99) })).not.toBeNull();
    await db.destroy();
  });

  it('daily: taken when none exists or the newest is 23 hours old', async () => {
    const { dataDir, databasePath, db } = await setup();
    const first = await takeIfDue({ databasePath, dataDir, now: at(0) });
    expect(first).not.toBeNull();
    expect(await takeIfDue({ databasePath, dataDir, now: at(1) })).toBeNull();
    age(first!, 24 * 3600);
    expect(await takeIfDue({ databasePath, dataDir, now: new Date() })).not.toBeNull();
    await db.destroy();
  });
});

describe('restore', () => {
  it('puts a backup back and keeps the replaced database', async () => {
    const { dataDir, databasePath, db } = await setup();
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    await db.updateTable('accounts_organization').set({ name: 'changed' }).execute();
    expect(orgName(databasePath)).toBe('changed');
    await db.destroy();
    writeFileSync(`${databasePath}-wal`, 'stale');
    await restoreBackup({ backup: saved, databasePath, dataDir, now: at(5) });
    expect(existsSync(`${databasePath}-wal`)).toBe(false);
    expect(orgName(databasePath)).toBe('original');
    const kept = path.join(backupsDir(dataDir), 'before-restore-20260101-000005.sqlite3');
    expect(orgName(kept)).toBe('changed');
  });

  it('restores into a folder with no database', async () => {
    const { dataDir, databasePath, db } = await setup();
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    await db.destroy();
    const fresh = mkdtempSync(path.join(tmpdir(), 'bk-'));
    const target = path.join(fresh, 'imageprep.sqlite3');
    await restoreBackup({ backup: saved, databasePath: target, dataDir: fresh });
    expect(orgName(target)).toBe('original');
    expect(databasePath).not.toBe(target);
  });

  it('ends every session in the restored database, not in the backup', async () => {
    const { dataDir, databasePath, db } = await setup();
    const seed = new DatabaseSync(databasePath);
    seed.exec('pragma foreign_keys = off');
    const columns = seed.prepare('pragma table_info(accounts_localsession)').all() as {
      name: string;
    }[];
    seed
      .prepare(
        `insert into accounts_localsession (${columns.map((c) => c.name).join()}) values (${columns
          .map(() => '?')
          .join()})`,
      )
      .run(...columns.map(() => 1));
    seed.close();
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    const sessions = (file: string) => {
      const h = new DatabaseSync(file, { readOnly: true });
      try {
        return (h.prepare('select count(*) as n from accounts_localsession').get() as { n: number })
          .n;
      } finally {
        h.close();
      }
    };
    expect(sessions(saved)).toBe(1);
    await restoreBackup({ backup: saved, databasePath, dataDir, db, now: at(1) });
    expect(sessions(databasePath)).toBe(0);
    expect(sessions(saved)).toBe(1);
    expect(existsSync(`${databasePath}.restore`)).toBe(false);
  });

  it('restores the oldest before-restore copy without pruning it away first', async () => {
    const { dataDir, databasePath, db } = await setup();
    await db.destroy();
    const folder = backupsDir(dataDir);
    mkdirSync(folder, { recursive: true });
    const oldest = path.join(folder, 'before-restore-20250101-000000.sqlite3');
    copyFileSync(databasePath, oldest);
    for (const day of [2, 3]) {
      copyFileSync(databasePath, path.join(folder, `before-restore-2025010${day}-000000.sqlite3`));
    }
    await restoreBackup({ backup: oldest, databasePath, dataDir, now: at(5) });
    expect(orgName(databasePath)).toBe('original');
    // and the three newest are what is left afterwards
    expect(existsSync(oldest)).toBe(false);
  });

  it("refuses what is not this app's database", async () => {
    const { dataDir, databasePath, db } = await setup();
    await db.destroy();
    const dir = mkdtempSync(path.join(tmpdir(), 'bk-'));
    const notDb = path.join(dir, 'x');
    writeFileSync(notDb, 'this is not a database at all, not even close');
    const other = path.join(dir, 'other.sqlite3');
    const o = new DatabaseSync(other);
    o.exec('create table t (x)');
    o.close();
    const junk = path.join(dir, 'junk.sqlite3');
    writeFileSync(junk, Buffer.alloc(8192, 1));
    for (const backup of [notDb, other, junk, path.join(dir, 'missing'), dir]) {
      await expect(restoreBackup({ backup, databasePath, dataDir })).rejects.toBeInstanceOf(
        RestoreError,
      );
    }
    if (posix) {
      const { symlinkSync } = await import('node:fs');
      const link = path.join(dir, 'link');
      symlinkSync(other, link);
      await expect(restoreBackup({ backup: link, databasePath, dataDir })).rejects.toBeInstanceOf(
        RestoreError,
      );
    }
    expect(orgName(databasePath)).toBe('original');
  });

  it('refuses a backup from a newer version of the app', async () => {
    const { dataDir, databasePath, db } = await setup();
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    const h = new DatabaseSync(saved);
    h.prepare('insert into schema_migrations (id, applied_at) values (?, ?)').run(
      '9999_future',
      'x',
    );
    h.close();
    await expect(restoreBackup({ backup: saved, databasePath, dataDir, db })).rejects.toThrow(
      /newer version/,
    );
    // refused before anything moved: the open handle still works
    expect(
      (await db.selectFrom('accounts_organization').select('name').executeTakeFirst())?.name,
    ).toBe('original');
    await db.destroy();
  });

  it('closes the open database before the files move', async () => {
    const { dataDir, databasePath, db } = await setup();
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    await db.updateTable('accounts_organization').set({ name: 'changed' }).execute();
    await restoreBackup({ backup: saved, databasePath, dataDir, now: at(5), db });
    await expect(db.selectFrom('accounts_organization').selectAll().execute()).rejects.toThrow();
    expect(orgName(databasePath)).toBe('original');
  });

  it('a failed restore keeps the database', async () => {
    const { dataDir, databasePath, db } = await setup();
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    await db.destroy();
    mkdirSync(`${databasePath}.restore`); // the temporary name is taken by a folder
    const error = await restoreBackup({ backup: saved, databasePath, dataDir }).catch((e) => e);
    expect(error).toBeInstanceOf(RestoreFailed);
    expect(error.reopened).toBeNull(); // no handle was given, so none is opened
    expect(orgName(databasePath)).toBe('original');
  });

  // Every failure after the open handle is closed: the original file stays, with its last commit, and the error
  // carries a fresh handle on it.
  const failures: [
    string,
    (s: Awaited<ReturnType<typeof setup>>) => Partial<Parameters<typeof restoreBackup>[0]>,
  ][] = [
    [
      'the before-restore copy fails',
      ({ dataDir }) => {
        // the before-restore name is taken by a folder
        mkdirSync(path.join(backupsDir(dataDir), 'before-restore-20260101-000005.sqlite3'), {
          recursive: true,
        });
        return {};
      },
    ],
    [
      'the temporary name is taken',
      ({ databasePath }) => {
        mkdirSync(`${databasePath}.restore`);
        return {};
      },
    ],
    [
      'the rename fails',
      () => ({
        fsOps: {
          rename: async () => {
            throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
          },
        },
      }),
    ],
  ];
  for (const [name, arrange] of failures) {
    it(`${name}: the original stays and is reopened`, async () => {
      const s = await setup();
      const { dataDir, databasePath, db } = s;
      const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
      await db.updateTable('accounts_organization').set({ name: 'changed' }).execute();
      const extra = arrange(s);
      const error = await restoreBackup({
        backup: saved,
        databasePath,
        dataDir,
        now: at(5),
        db,
        ...extra,
      }).catch((e) => e);
      expect(error).toBeInstanceOf(RestoreFailed);
      expect(error).toBeInstanceOf(RestoreError);
      expect(error.cause).toBeInstanceOf(Error);
      // the closed handle stays closed; the reopened one sees the last commit
      await expect(db.selectFrom('accounts_organization').selectAll().execute()).rejects.toThrow();
      const reopened: Db = error.reopened;
      expect(
        (await reopened.selectFrom('accounts_organization').select('name').executeTakeFirst())
          ?.name,
      ).toBe('changed');
      await reopened.destroy();
      expect(existsSync(`${databasePath}.restore`)).toBe(name === 'the temporary name is taken');
    });
  }

  it('a reader holding an older snapshot fails the restore before -wal is touched', async () => {
    const { dataDir, databasePath, db } = await setup();
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    // another connection (the hourly backup's reader) holds a snapshot from before the next commit
    const reader = new DatabaseSync(databasePath, { readOnly: true });
    reader.exec('begin');
    reader.prepare('select count(*) from accounts_organization').get();
    await db
      .insertInto('accounts_organization')
      .values({
        name: 'committed',
        slug: 'committed',
        is_active: 1,
        created_at: '2026-01-01 00:00:00.000000',
      })
      .execute();
    try {
      const error = await restoreBackup({
        backup: saved,
        databasePath,
        dataDir,
        now: at(5),
        db,
        busyTimeoutMs: 50,
        fsOps: {
          rename: async () => {
            throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
          },
        },
      }).catch((e) => e);
      expect(error).toBeInstanceOf(RestoreFailed);
      expect((error.cause as Error).message).toMatch(/checkpointed/);
      const reopened: Db = error.reopened;
      const names = (
        await reopened.selectFrom('accounts_organization').select('name').execute()
      ).map((r) => r.name);
      expect(names).toContain('committed');
      await reopened.destroy();
    } finally {
      reader.exec('rollback');
      reader.close();
    }
  });

  it('a failure to reopen gives a null handle', async () => {
    const { dataDir, databasePath, db } = await setup();
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    mkdirSync(`${databasePath}.restore`);
    const error = await restoreBackup({
      backup: saved,
      databasePath,
      dataDir,
      db,
      reopen: () => Promise.reject(new Error('no')),
    }).catch((e) => e);
    expect(error).toBeInstanceOf(RestoreFailed);
    expect(error.reopened).toBeNull();
    expect(orgName(databasePath)).toBe('original');
  });
});

/** Overwrites the page that holds the organizations: SQLite still opens the file and still copies it. */
function damagePage(databasePath: string): void {
  const h = new DatabaseSync(databasePath);
  const { page_size } = h.prepare('pragma page_size').get() as { page_size: number };
  const { rootpage } = h
    .prepare("select rootpage from sqlite_master where name = 'accounts_organization'")
    .get() as { rootpage: number };
  h.close();
  const bytes = readFileSync(databasePath);
  bytes.fill(9, (rootpage - 1) * page_size, rootpage * page_size);
  writeFileSync(databasePath, bytes);
}

const names = (folder: string) => readdirSync(folder).sort();

describe('a damaged database never costs a sound backup', () => {
  async function threeBackups() {
    const s = await setup();
    for (let n = 0; n < 3; n++) await takeBackup({ ...s, now: at(n) });
    await s.db.destroy();
    return { ...s, folder: backupsDir(s.dataDir) };
  }
  const allSound = async (folder: string) => {
    const found = await existingBackups(folder);
    expect(found.map((f) => path.basename(f))).toEqual(
      [0, 1, 2].map((n) => `imageprep-20260101-00000${n}.sqlite3`),
    );
    for (const file of found) await checkBackup(file);
    // and nothing else is left: no part, no side file
    expect(names(folder)).toEqual(found.map((f) => path.basename(f)));
  };

  it('a damaged page: repeated starts and the daily backup keep the three', async () => {
    const { databasePath, dataDir, folder } = await threeBackups();
    damagePage(databasePath);
    for (const n of [10, 11, 12]) {
      age((await existingBackups(folder)).at(-1)!, 2 * 3600);
      await expect(takeAtStart({ databasePath, dataDir })).rejects.toBeInstanceOf(BackupUnsound);
      age((await existingBackups(folder)).at(-1)!, 24 * 3600);
      await expect(takeIfDue({ databasePath, dataDir })).rejects.toBeInstanceOf(BackupUnsound);
      await expect(takeBackup({ databasePath, dataDir, now: at(n) })).rejects.toThrow();
    }
    await allSound(folder);
  });

  it('a file SQLite cannot read: the same', async () => {
    const { databasePath, dataDir, folder } = await threeBackups();
    writeFileSync(databasePath, Buffer.alloc(8192, 3));
    age((await existingBackups(folder)).at(-1)!, 2 * 3600);
    await expect(takeAtStart({ databasePath, dataDir })).rejects.toMatchObject({ errcode: 26 });
    await allSound(folder);
  });

  it('with a migration to run, an unchanged database adds no copy however often it starts', async () => {
    const { dataDir, databasePath, db } = await setup();
    await db.destroy();
    const h = new DatabaseSync(databasePath);
    h.exec('delete from schema_migrations'); // every migration is pending
    h.close();
    const first = await takeAtStart({ databasePath, dataDir, now: at(0) });
    age(databasePath, 3 * 3600);
    age(first!, 2 * 3600);
    expect(await takeAtStart({ databasePath, dataDir })).toBeNull();
    age(databasePath, 60); // written since
    expect(await takeAtStart({ databasePath, dataDir })).not.toBeNull();
    // and a write that is still only in the WAL counts too
    age(databasePath, 3 * 3600);
    age((await existingBackups(backupsDir(dataDir))).at(-1)!, 2 * 3600);
    writeFileSync(`${databasePath}-wal`, 'frames');
    expect(await takeAtStart({ databasePath, dataDir, now: at(9) })).not.toBeNull();
  });
});

describe('restore over a damaged or missing database', () => {
  const damages: [string, (databasePath: string) => void][] = [
    [
      'a damaged header',
      (file) => {
        const bytes = readFileSync(file);
        bytes.fill(7, 0, 100);
        writeFileSync(file, bytes);
      },
    ],
    ['not a database at all', (file) => writeFileSync(file, Buffer.alloc(8192, 3))],
    ['a truncated file', (file) => truncateSync(file, Math.floor(statSync(file).size / 2) + 100)],
    ['a file cut to its first bytes', (file) => truncateSync(file, 50)],
    ['a damaged page', damagePage],
  ];
  for (const [name, damage] of damages) {
    it(`${name}: restores, and the old bytes stay on disk`, async () => {
      const { dataDir, databasePath, db } = await setup();
      const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
      await db.destroy();
      damage(databasePath);
      writeFileSync(`${databasePath}-wal`, 'old frames');
      const old = readFileSync(databasePath);
      await restoreBackup({ backup: saved, databasePath, dataDir, now: at(5) });
      expect(orgName(databasePath)).toBe('original');
      expect(existsSync(`${databasePath}-wal`)).toBe(false);
      const kept = path.join(backupsDir(dataDir), 'damaged-20260101-000005.sqlite3');
      expect(readFileSync(kept).equals(old)).toBe(true);
      expect(readFileSync(`${kept}-wal`, 'utf8')).toBe('old frames');
      // pruning leaves them
      for (let n = 10; n < 15; n++) await takeBackup({ databasePath, dataDir, now: at(n) });
      expect(existsSync(kept) && existsSync(`${kept}-wal`)).toBe(true);
    });
  }

  it('a missing database keeps a WAL left behind, and an empty one is nothing to keep', async () => {
    const { dataDir, databasePath, db } = await setup();
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    await db.destroy();
    rmSync(databasePath);
    writeFileSync(`${databasePath}-wal`, 'orphan');
    await restoreBackup({ backup: saved, databasePath, dataDir, now: at(5) });
    expect(orgName(databasePath)).toBe('original');
    const folder = backupsDir(dataDir);
    expect(readFileSync(path.join(folder, 'damaged-20260101-000005.sqlite3-wal'), 'utf8')).toBe(
      'orphan',
    );
    truncateSync(databasePath, 0);
    await restoreBackup({ backup: saved, databasePath, dataDir, now: at(6) });
    expect(orgName(databasePath)).toBe('original');
    expect(names(folder).filter((n) => n.includes('000006'))).toEqual([]);
  });

  it('a damaged database another connection holds is not replaced', async () => {
    const { dataDir, databasePath, db } = await setup();
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    await db.destroy();
    damagePage(databasePath);
    const holder = new DatabaseSync(databasePath);
    holder.exec('begin immediate');
    try {
      const error = await restoreBackup({
        backup: saved,
        databasePath,
        dataDir,
        now: at(5),
        busyTimeoutMs: 50,
      }).catch((e) => e);
      expect(error).toBeInstanceOf(RestoreFailed);
      expect(existsSync(`${databasePath}.restore`)).toBe(false);
      expect(() => orgName(databasePath)).toThrow(); // still the damaged one
    } finally {
      holder.exec('rollback');
      holder.close();
    }
  });
});

/** A row with every column set to 1 but those given, foreign keys off. */
function seedRow(file: string, table: string, set: Record<string, string | number>): void {
  const h = new DatabaseSync(file);
  h.exec('pragma foreign_keys = off');
  const columns = (h.prepare(`pragma table_info(${table})`).all() as { name: string }[]).map(
    (c) => c.name,
  );
  h.prepare(
    `insert into ${table} (${columns.join()}) values (${columns.map(() => '?').join()})`,
  ).run(...columns.map((c) => set[c] ?? 1));
  h.close();
}

/** A build whose modules bring a table of their own, with the deletion columns the pictures have. */
const BOARDS = withMigrations([
  {
    id: 'boards_0001_tables',
    sql: 'create table boards_board (id text primary key, is_deleted bool not null, deleted_at datetime null)',
  },
]);

describe('a database with a module’s migrations', () => {
  const build = { migrations: BOARDS };

  it('is known to a list that has them, and a newer version’s to one that has not', async () => {
    const { dataDir, databasePath, db } = await setup();
    migrate(db, BOARDS);
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    await db.updateTable('accounts_organization').set({ name: 'changed' }).execute();
    await expect(checkBackup(saved, BOARDS)).resolves.toBeUndefined();
    await expect(checkBackup(saved)).rejects.toMatchObject({ code: 'newer' });
    const options = { backup: saved, databasePath, dataDir, now: at(5) };
    // refused before anything is closed
    await expect(restoreBackup({ ...options, db })).rejects.toMatchObject({ code: 'newer' });
    expect(await db.selectFrom('accounts_organization').select('name').execute()).toHaveLength(1);
    await restoreBackup({ ...options, ...build, db });
    expect(orgName(databasePath)).toBe('original');
    expect(appliedMigrations(databasePath)).toEqual(['0001_tables', 'boards_0001_tables']);
  });

  it('a backup from before the module is migrated as it is put back', async () => {
    const { dataDir, databasePath, db } = await setup();
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    await db.destroy();
    await restoreBackup({ backup: saved, databasePath, dataDir, now: at(5), ...build });
    expect(appliedMigrations(databasePath)).toEqual(['0001_tables', 'boards_0001_tables']);
  });

  it('a start with a module’s migration to run backs up first; the next start adds none', async () => {
    const { dataDir, databasePath, db } = await setup();
    const first = await takeBackup({ databasePath, dataDir });
    // written to since: the copy under an hour old does not do for a migration
    await db.updateTable('accounts_organization').set({ name: 'later' }).execute();
    await db.destroy();
    age(first, 60);
    const start = { databasePath, dataDir };
    expect(await takeAtStart(start)).toBeNull(); // the engine alone has nothing to run
    const saved = await takeAtStart({ ...start, ...build, now: at(3) });
    expect(orgName(saved!)).toBe('later');
    const again = await openDatabase({ path: databasePath });
    migrate(again, BOARDS);
    await again.destroy();
    const after = await takeAtStart({ ...start, ...build, now: new Date() });
    expect(appliedMigrations(after!)).toEqual(['0001_tables', 'boards_0001_tables']);
    expect(await takeAtStart({ ...start, ...build })).toBeNull();
  });
});

describe('the copy that takes the database’s place', () => {
  it('dates what was soft-deleted anew, so the next purge does not take its files', async () => {
    const { dataDir, databasePath, db } = await setup();
    migrate(db, BOARDS);
    await db.destroy();
    const old = '2020-01-01 00:00:00.000000';
    // every table that has the column, a module's too
    const tables = ['images_image', 'boards_board'];
    for (const table of tables) {
      seedRow(databasePath, table, { id: 'gone', is_deleted: 1, deleted_at: old });
      seedRow(databasePath, table, { id: 'live', is_deleted: 0, deleted_at: old });
    }
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    await restoreBackup({
      backup: saved,
      databasePath,
      dataDir,
      now: at(7),
      migrations: BOARDS,
    });
    const h = new DatabaseSync(databasePath, { readOnly: true });
    for (const table of tables) {
      expect(h.prepare(`select id, deleted_at from ${table} order by id`).all()).toEqual([
        { id: 'gone', deleted_at: '2026-01-01 00:00:07.000000' },
        { id: 'live', deleted_at: old },
      ]);
    }
    h.close();
  });

  it('is opened and migrated before it replaces anything', async () => {
    const { dataDir, databasePath, db } = await setup();
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    await db.updateTable('accounts_organization').set({ name: 'changed' }).execute();
    await db.destroy();
    const h = new DatabaseSync(saved);
    h.exec('delete from schema_migrations'); // the migration would run again, and fail on what is there
    h.close();
    await expect(
      restoreBackup({ backup: saved, databasePath, dataDir, now: at(5) }),
    ).rejects.toBeInstanceOf(RestoreFailed);
    expect(orgName(databasePath)).toBe('changed');
    expect(readdirSync(dataDir).filter((n) => n.includes('.restore'))).toEqual([]);
  });

  it('takes nothing from the side files of an interrupted restore', async () => {
    const { dataDir, databasePath, db } = await setup();
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    await db.destroy();
    // a real WAL: left beside the staged copy, SQLite would replay it into the restored database
    const h = new DatabaseSync(databasePath);
    h.exec("pragma wal_autocheckpoint = 0; update accounts_organization set name = 'stale'");
    const frames = readFileSync(`${databasePath}-wal`);
    h.close();
    writeFileSync(`${databasePath}.restore`, 'left over');
    writeFileSync(`${databasePath}.restore-wal`, frames);
    writeFileSync(`${databasePath}.restore-journal`, 'left over');
    await restoreBackup({ backup: saved, databasePath, dataDir, now: at(5) });
    expect(orgName(databasePath)).toBe('original');
    expect(readdirSync(dataDir).filter((n) => n.includes('.restore'))).toEqual([]);
  });

  it('a backup with another migration, even as many, is from a newer version', async () => {
    const { dataDir, databasePath, db } = await setup();
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    await db.destroy();
    const h = new DatabaseSync(saved);
    h.exec("update schema_migrations set id = '0001_other'");
    h.close();
    await expect(checkBackup(saved)).rejects.toMatchObject({ code: 'newer' });
  });

  it('a backup made by an earlier baseline is refused like it, and nothing is touched', async () => {
    const { dataDir, databasePath, db } = await setup();
    const saved = await takeBackup({ databasePath, dataDir, now: at(0) });
    await db.updateTable('accounts_organization').set({ name: 'changed' }).execute();
    const h = new DatabaseSync(saved);
    h.exec("update schema_migrations set id = '0001_baseline'");
    h.close();
    const options = { backup: saved, databasePath, dataDir, db };
    await expect(restoreBackup(options)).rejects.toMatchObject({ code: 'newer' });
    expect(await db.selectFrom('accounts_organization').select('name').execute()).toEqual([
      { name: 'changed' },
    ]);
    await db.destroy();
  });
});

export type { Db };
