// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The restore command on the composed app: the main process's route, what it refuses, that it stops the
// backup timer before it restores, and both ways it ends (restored, and `RestoreFailed`), after which the app is closed
// and started again, as the shell does.
import { copyFileSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { awake } from '@imageprep/procs';
import { ZipWriter, backupsDir, takeBackup } from '@imageprep/storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { composeApp, type AppConfig, type EngineApp } from '../src/index.js';
import { isOwnBackup } from '../src/restore.js';
import { LAUNCH, MAIN, SECRETS, cleanup, tempDir } from './helpers.js';

const HOST = '127.0.0.1:5000';

let dataDir: string;
let app: EngineApp;
let server: http.Server;
let token = '';
let logs: string[];

function config(): AppConfig {
  return {
    launchToken: LAUNCH,
    mainToken: MAIN,
    allowedOrigin: 'app://imageprep',
    host: HOST,
    dataDir,
    installDir: path.join(dataDir, 'shared'),
    secrets: SECRETS,
    env: 'desktop',
    log: (line) => logs.push(line),
  };
}

function call(route: string, body?: unknown, main = true) {
  const { port } = server.address() as { port: number };
  return new Promise<{ status: number; json: Record<string, never> }>((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request(
      {
        port,
        host: '127.0.0.1',
        method: 'POST',
        path: route,
        headers: {
          host: HOST,
          'x-imageprep-launch-token': LAUNCH,
          ...(main && { 'x-imageprep-main-token': MAIN }),
          ...(token && { authorization: `Bearer ${token}`, 'x-organization-id': '1' }),
          ...(payload !== undefined && { 'content-type': 'application/json' }),
        },
      },
      (res) => {
        let text = '';
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, json: JSON.parse(text || 'null') }),
        );
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

const restore = (file: unknown, main = true) =>
  call('/api/v1/library/restore/', { path: file }, main);

/** The tag names in the database file, read after the app is closed. */
function tags(): string[] {
  const db = new DatabaseSync(path.join(dataDir, 'imageprep.sqlite3'), { readOnly: true });
  try {
    return db
      .prepare('select name from images_tag order by name')
      .all()
      .map((row) => String(row.name));
  } finally {
    db.close();
  }
}

const backup = () =>
  takeBackup({
    databasePath: path.join(dataDir, 'imageprep.sqlite3'),
    dataDir,
    now: new Date('2026-01-02T03:04:05Z'),
  });

beforeEach(async () => {
  dataDir = tempDir();
  logs = [];
  token = '';
  // the process's clock keeps one timer for good, from when it is first asked: not one of the app's
  awake.now();
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  app = await composeApp(config());
  server = http.createServer(app.listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const setup = await call('/api/v1/local/setup/', { password_protected: false });
  token = (setup.json as unknown as { session: { token: string } }).session.token;
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  await app.close();
  vi.useRealTimers();
  cleanup();
});

describe('closing the app with an export running (the shell’s quit)', () => {
  it('stops it, and waits until its partial file is gone', async () => {
    const out = tempDir();
    const add = ZipWriter.prototype.addFile;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let reached: () => void = () => {};
    const writing = new Promise<void>((resolve) => (reached = resolve));
    vi.spyOn(ZipWriter.prototype, 'addFile').mockImplementation(async function (
      this: ZipWriter,
      ...args
    ) {
      reached();
      await held;
      return add.apply(this, args);
    });
    const exporting = call('/api/v1/library/export/', { path: path.join(out, 'lib.imageprep') });
    await writing;
    await vi.waitFor(() => expect(readdirSync(out).join()).toMatch(/\.part$/));
    let closed = false;
    const closing = app.close().then(() => (closed = true));
    for (let turn = 0; turn < 20; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    expect(closed).toBe(false);
    release();
    await closing;
    expect(readdirSync(out)).toEqual([]);
    expect(await exporting).toMatchObject({ status: 409, json: { code: 'canceled' } });
    vi.restoreAllMocks();
  });
});

describe('POST /api/v1/library/restore/', () => {
  it('puts the backup back and stops the backup timer', async () => {
    expect((await call('/api/v1/tags/', { name: 'before' })).status).toBe(201);
    const file = await backup();
    expect((await call('/api/v1/tags/', { name: 'after' })).status).toBe(201);
    expect(vi.getTimerCount()).toBe(1);

    const answer = await restore(file);
    expect(answer).toEqual({ status: 200, json: { restored: true } });
    expect(vi.getTimerCount()).toBe(0);
    // the replaced database is kept, and closing the app (the shell's restart) does not throw
    await app.close();
    expect(tags()).toEqual(['before']);
    expect(logs.join('\n')).not.toContain(dataDir);
  });

  it('answers 500 restore_failed and leaves the database as it was', async () => {
    await call('/api/v1/tags/', { name: 'before' });
    const file = await backup();
    await call('/api/v1/tags/', { name: 'after' });
    // the temporary name the restore copies to is taken by a folder
    mkdirSync(path.join(dataDir, 'imageprep.sqlite3.restore'));

    const answer = await restore(file);
    expect(answer.status).toBe(500);
    expect(answer.json).toMatchObject({ code: 'restore_failed' });
    expect(vi.getTimerCount()).toBe(0);
    await app.close();
    expect(tags()).toEqual(['after', 'before']);
    expect(logs).toContain('Restore failed: RestoreFailed');
  });

  it('refuses a damaged or newer backup and carries on serving', async () => {
    const folder = backupsDir(dataDir);
    mkdirSync(folder, { recursive: true });
    const damaged = path.join(folder, 'imageprep-20260101-000000.sqlite3');
    writeFileSync(damaged, 'not a database');
    expect((await restore(damaged)).json).toMatchObject({ code: 'not_a_backup' });

    const newer = await backup();
    const db = new DatabaseSync(newer);
    db.prepare('insert into schema_migrations (id, applied_at) values (?, ?)').run(
      '9999_later',
      'x',
    );
    db.close();
    const answer = await restore(newer);
    expect([answer.status, answer.json]).toMatchObject([409, { code: 'schema_too_new' }]);

    expect(vi.getTimerCount()).toBe(1);
    expect((await call('/api/v1/tags/', { name: 'still here' })).status).toBe(201);
  });

  it('is for the main process alone, and takes only a backup of this profile', async () => {
    const file = await backup();
    expect((await restore(file, false)).status).toBe(403);
    token = '';
    expect((await restore(file)).status).toBe(401);
  });

  it('accepts only its own names directly in the backups folder', async () => {
    const file = await backup();
    const folder = backupsDir(dataDir);
    const copy = (name: string) => {
      const target = path.join(folder, name);
      mkdirSync(path.dirname(target), { recursive: true });
      copyFileSync(file, target);
      return target;
    };
    expect(await isOwnBackup(file, dataDir)).toBe(true);
    expect(await isOwnBackup(copy('before-restore-20260101-000000.sqlite3'), dataDir)).toBe(true);
    for (const name of [
      'other.sqlite3',
      'imageprep-1.sqlite3',
      'sub/imageprep-20260101-000000.sqlite3',
    ])
      expect(await isOwnBackup(copy(name), dataDir)).toBe(false);
    const outside = path.join(dataDir, 'imageprep-20260101-000000.sqlite3');
    copyFileSync(file, outside);
    expect(await isOwnBackup(outside, dataDir)).toBe(false);
    expect(await isOwnBackup('imageprep-20260101-000000.sqlite3', dataDir)).toBe(false);
    rmSync(folder, { recursive: true });
    expect(await isOwnBackup(file, dataDir)).toBe(false);
  });
});
