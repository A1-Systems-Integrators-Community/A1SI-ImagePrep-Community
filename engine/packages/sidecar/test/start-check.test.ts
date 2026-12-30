// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Starts the database stops: the exit codes the shell reads.
import {
  chmodSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { backupsDir } from '@imageprep/storage';
import { afterEach, describe, expect, it } from 'vitest';
import { BackupRequired, EXIT, startExitCode } from '../src/index.js';
import { checkAndBackUp } from '../src/start-check.js';
import { asBefore, change, orgName, profile, runMain, start } from './database-profile.js';
import { cleanup, handshakeLine, tempDir } from './helpers.js';

afterEach(cleanup);

describe('a start the database stops', () => {
  it.each([
    [
      'a newer version’s database',
      (file: string) =>
        change(
          file,
          "pragma journal_mode = delete; update schema_migrations set id = '0009_x' where id = '0001_tables'",
        ),
    ],
    ['one an earlier baseline made', asBefore],
  ])('%s is left byte for byte, with no backup and no WAL', async (_name, make) => {
    const { dataDir, databasePath } = await profile();
    make(databasePath);
    const before = readFileSync(databasePath);
    const backups = readdirSync(backupsDir(dataDir));
    const old = new Date(Date.now() - 48 * 3600 * 1000);
    utimesSync(path.join(backupsDir(dataDir), backups[0]!), old, old); // a backup is due
    const ended = await start(dataDir);
    expect([ended.code, ended.ready]).toEqual([EXIT.databaseNewer, false]);
    expect(readFileSync(databasePath).equals(before)).toBe(true);
    expect(readdirSync(backupsDir(dataDir))).toEqual(backups);
    expect(readdirSync(dataDir).filter((n) => n.startsWith('imageprep.'))).toEqual([
      'imageprep.sqlite3',
    ]);
    expect(ended.log).not.toContain(dataDir);
  });

  it('a file SQLite cannot read is its own exit code', async () => {
    const { dataDir, databasePath } = await profile();
    writeFileSync(databasePath, Buffer.alloc(8192, 3));
    const ended = await start(dataDir);
    expect([ended.code, ended.ready]).toEqual([EXIT.databaseDamaged, false]);
    expect(readFileSync(databasePath).equals(Buffer.alloc(8192, 3))).toBe(true);
  });

  // a file in the folder's place fails `readdir` on every system; taken rights only where they bind (not Windows, root)
  const rightsBind = process.platform !== 'win32' && process.getuid?.() !== 0;
  it.each([
    [
      'ENOTDIR',
      true,
      (folder: string) => {
        rmSync(folder, { recursive: true });
        writeFileSync(folder, 'in the way');
      },
    ],
    ['EACCES', rightsBind, (folder: string) => chmodSync(folder, 0o000)],
  ])('starts no blank profile when the backups cannot be read (%s)', async (code, runs, block) => {
    if (!runs) return;
    const { dataDir, databasePath } = await profile();
    rmSync(databasePath);
    block(backupsDir(dataDir));
    try {
      const check = checkAndBackUp({ databasePath, dataDir, log: () => {} });
      await expect(check).rejects.toMatchObject({ code });
      const ended = await start(dataDir);
      expect([ended.ready, ended.code === 0]).toEqual([false, false]);
      expect(existsSync(databasePath)).toBe(false);
    } finally {
      if (code === 'EACCES') chmodSync(backupsDir(dataDir), 0o700);
    }
  });

  it('never migrates without a backup', async () => {
    const { dataDir, databasePath } = await profile();
    // every migration pending, and the backups folder taken by a file
    change(databasePath, 'drop table schema_migrations');
    rmSync(backupsDir(dataDir), { recursive: true });
    writeFileSync(backupsDir(dataDir), 'in the way');
    const log: string[] = [];
    await expect(
      checkAndBackUp({ databasePath, dataDir, log: (l) => log.push(l) }),
    ).rejects.toBeInstanceOf(BackupRequired);
    expect(log).toEqual([expect.stringMatching(/^Start backup failed: /)]);
    const ended = await start(dataDir);
    expect(ended.code).toBe(EXIT.backupFailed);
    const h = new DatabaseSync(databasePath, { readOnly: true });
    expect(
      h.prepare("select count(*) as n from sqlite_master where name = 'schema_migrations'").get(),
    ).toEqual({ n: 0 });
    h.close();
  });

  const backupBytes = (dataDir: string) =>
    Object.fromEntries(
      readdirSync(backupsDir(dataDir)).map((n) => [
        n,
        readFileSync(path.join(backupsDir(dataDir), n)).toString('base64'),
      ]),
    );

  it.each([
    ['gone', (databasePath: string) => rmSync(databasePath)],
    ['empty', (databasePath: string) => writeFileSync(databasePath, '')],
  ])('a database that is %s with backups of it is no new profile', async (_name, lose) => {
    const { dataDir, databasePath } = await profile();
    const kept = backupBytes(dataDir);
    lose(databasePath);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const ended = await start(dataDir);
      expect([ended.code, ended.ready]).toEqual([EXIT.databaseDamaged, false]);
    }
    expect(backupBytes(dataDir)).toEqual(kept);
    expect(existsSync(databasePath) ? statSync(databasePath).size : 0).toBe(0);
  });

  // The tags are a table no start reads; the account is the one the review found.
  it.each(['images_tag', 'accounts_localaccount'])(
    'a damaged %s page stops the start',
    async (table) => {
      const { dataDir, databasePath } = await profile();
      const kept = backupBytes(dataDir);
      const h = new DatabaseSync(databasePath);
      const { page_size } = h.prepare('pragma page_size').get() as { page_size: number };
      const { rootpage } = h
        .prepare('select rootpage from sqlite_master where name = ?')
        .get(table) as { rootpage: number };
      h.close();
      const bytes = readFileSync(databasePath);
      bytes.fill(9, (rootpage - 1) * page_size, rootpage * page_size);
      writeFileSync(databasePath, bytes);
      const ended = await start(dataDir);
      expect([ended.code, ended.ready]).toEqual([EXIT.databaseDamaged, false]);
      expect(readFileSync(databasePath).equals(bytes)).toBe(true);
      expect(backupBytes(dataDir)).toEqual(kept);
    },
  );

  it('a failed migration is its own exit code, and retries keep the good backup', async () => {
    const { dataDir, databasePath, name } = await profile();
    // the baseline is pending again, over tables that exist: an ordinary SQLite error
    change(databasePath, 'drop table schema_migrations');
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const ended = await start(dataDir);
      expect([ended.code, ended.ready]).toEqual([EXIT.migrationFailed, false]);
    }
    const left = readdirSync(backupsDir(dataDir));
    expect(left).toContain(name);
    expect(left.length).toBeLessThanOrEqual(2);
    expect(orgName(databasePath)).toBe('original');
  });

  it('with nothing to migrate a failed backup is logged and the app starts', async () => {
    const { dataDir } = await profile();
    rmSync(backupsDir(dataDir), { recursive: true });
    writeFileSync(backupsDir(dataDir), 'in the way');
    const ended = await start(dataDir);
    expect([ended.code, ended.ready]).toEqual([EXIT.stopped, true]);
    expect(ended.log).toContain('Start backup failed: ');
  });

  it('says what it is doing, so that nobody takes a long check for a hang', async () => {
    const { dataDir } = await profile();
    expect((await start(dataDir)).steps).toEqual([
      'opening',
      'checking',
      'checking',
      'backing_up',
      'opening',
    ]);
    const said: string[] = [];
    const old = await profile();
    change(old.databasePath, 'drop table schema_migrations');
    await checkAndBackUp({ ...old, log: () => {}, onStep: (step) => said.push(step) });
    expect(said).toEqual(['checking', 'backing_up', 'upgrading']);
  });

  it('a new profile starts, and another failure keeps exit 1', async () => {
    const dataDir = tempDir();
    expect(await start(dataDir)).toMatchObject({ code: EXIT.stopped, ready: true });
    const broken = await runMain(['--data-dir', dataDir], handshakeLine(), () =>
      Promise.reject(new Error('something else')),
    );
    expect(broken.code).toBe(EXIT.died);
    expect(startExitCode(new Error('x'))).toBeNull();
    expect(startExitCode({ errcode: 11 })).toBe(EXIT.databaseDamaged);
  });
});
