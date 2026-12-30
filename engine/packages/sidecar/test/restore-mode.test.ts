// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Restore with the engine stopped: the sidecar's `--restore` mode, through `main`.
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { backupsDir } from '@imageprep/storage';
import { afterEach, describe, expect, it } from 'vitest';
import { EXIT, restoreMode } from '../src/index.js';
import { acquireLock, LOCK_FILE } from '../src/lock.js';
import { parseRequest } from '../src/restore-mode.js';
import { asBefore, change, orgName, profile, restore, start } from './database-profile.js';
import { cleanup } from './helpers.js';

afterEach(cleanup);

describe('restore mode', () => {
  it('replaces a database that cannot be read, and the app then starts', async () => {
    const { dataDir, databasePath, name } = await profile();
    writeFileSync(databasePath, Buffer.alloc(8192, 3));
    mkdirSync(path.join(dataDir, 'library'), { recursive: true });
    writeFileSync(path.join(dataDir, 'library', 'keep'), 'x');
    writeFileSync(path.join(dataDir, 'other.file'), 'k');
    const ended = await restore(dataDir, name);
    expect(ended.code).toBe(EXIT.stopped);
    expect(ended.ready).toBe(false); // no listener, no READY
    expect(orgName(databasePath)).toBe('original');
    expect(readFileSync(path.join(dataDir, 'library', 'keep'), 'utf8')).toBe('x');
    expect(readFileSync(path.join(dataDir, 'other.file'), 'utf8')).toBe('k');
    expect(readdirSync(dataDir).filter((n) => n.startsWith('secret'))).toEqual([]);
    expect(await start(dataDir)).toMatchObject({ code: EXIT.stopped, ready: true });
  });

  it('gets out of a newer version’s database', async () => {
    const { dataDir, databasePath, name } = await profile();
    change(databasePath, "update schema_migrations set id = '0009_x' where id = '0001_tables'");
    expect((await restore(dataDir, name)).code).toBe(EXIT.stopped);
    expect(await start(dataDir)).toMatchObject({ ready: true });
  });

  it('takes only a sound backup of this app, directly in backups/, by name', async () => {
    const { dataDir, databasePath, backup, name } = await profile();
    change(databasePath, "update accounts_organization set name = 'current'");
    const folder = backupsDir(dataDir);
    copyFileSync(backup, path.join(dataDir, 'imageprep-20260101-000000.sqlite3'));
    copyFileSync(backup, path.join(folder, 'other.sqlite3'));
    copyFileSync(backup, path.join(folder, 'damaged-20260101-000000.sqlite3'));
    writeFileSync(path.join(folder, 'imageprep-20260101-000001.sqlite3'), 'junk');
    mkdirSync(path.join(folder, 'imageprep-20260101-000002.sqlite3'));
    const refused: unknown[] = [
      '../imageprep-20260101-000000.sqlite3',
      backup,
      'other.sqlite3',
      'damaged-20260101-000000.sqlite3',
      'imageprep-20260101-000001.sqlite3',
      'imageprep-20260101-000002.sqlite3',
      'imageprep-20260101-000003.sqlite3',
      '',
    ];
    if (process.platform !== 'win32') {
      symlinkSync(backup, path.join(folder, 'imageprep-20260101-000004.sqlite3'));
      refused.push('imageprep-20260101-000004.sqlite3');
    }
    for (const given of refused)
      expect((await restore(dataDir, given)).code, String(given)).toBe(EXIT.restoreRefused);
    const newer = path.join(folder, 'imageprep-20260101-000005.sqlite3');
    copyFileSync(backup, newer);
    change(newer, "update schema_migrations set id = '0009_x' where id = '0001_tables'");
    expect((await restore(dataDir, path.basename(newer))).code).toBe(EXIT.databaseNewer);
    copyFileSync(backup, newer);
    asBefore(newer);
    expect((await restore(dataDir, path.basename(newer))).code).toBe(EXIT.databaseNewer);
    expect(orgName(databasePath)).toBe('current');
    expect((await restore(dataDir, name)).code).toBe(EXIT.stopped);
    expect(orgName(databasePath)).toBe('original');
  });

  it('refuses a request, an argument list or a data folder that is not one', async () => {
    const { dataDir, name } = await profile();
    const deps = () => {
      const stdin = new PassThrough();
      return { stdin, log: () => {}, handshakeTimeoutMs: 1000 };
    };
    const call = async (argv: string[], line: string | null) => {
      const d = deps();
      const done = restoreMode(argv, d);
      if (line === null) d.stdin.end();
      else d.stdin.write(line);
      return done;
    };
    const argv = ['--data-dir', dataDir, '--restore'];
    const good = `${JSON.stringify({ backup: name })}\n`;
    expect(await call(['--restore', '--data-dir', dataDir], good)).toBe(EXIT.usage);
    expect(await call([...argv, 'x'], good)).toBe(EXIT.usage);
    expect(await call(['--data-dir', 'relative', '--restore'], good)).toBe(EXIT.usage);
    for (const line of ['nonsense\n', 'null\n', '{"backup":1}\n', '{"backup":"a","x":1}\n', null])
      expect(await call(argv, line)).toBe(EXIT.handshake);
    const notAFolder = path.join(dataDir, 'a-file');
    writeFileSync(notAFolder, 'x');
    expect(await call(['--data-dir', notAFolder, '--restore'], good)).toBe(EXIT.dataDir);
    expect(parseRequest('{"backup":"a"}')).toBe('a');
  });

  it('does not run while another sidecar holds the data folder', async () => {
    const { dataDir, name } = await profile();
    const release = acquireLock(path.join(dataDir, LOCK_FILE));
    const before = statSync(path.join(dataDir, 'imageprep.sqlite3')).mtimeMs;
    expect((await restore(dataDir, name)).code).toBe(EXIT.inUse);
    expect(statSync(path.join(dataDir, 'imageprep.sqlite3')).mtimeMs).toBe(before);
    release();
  });
});
