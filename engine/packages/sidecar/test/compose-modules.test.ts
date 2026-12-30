// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies in tests are untyped JSON */
// The app composed with one made-up module (`boards.ts`): everything it brings reaches the part of the app that uses it, and
// its database goes the whole way round: started, backed up, put back by the route and with the engine stopped, and started
// again.
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { appliedMigrations, MIGRATIONS } from '@imageprep/db';
import { keyDeriver } from '@imageprep/modules';
import { backupsDir, takeBackup } from '@imageprep/storage';
import { connectServer, type ApiClient, type Json } from '@imageprep/testkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { composeApp, EXIT, type EngineApp } from '../src/index.js';
import { boardsIn, opened } from './boards.js';
import { change, profile, restore, start } from './database-profile.js';
import { LAUNCH, MAIN, SECRETS, cleanup, tempDir } from './helpers.js';
import { limit } from '../../../test/machine.mjs';

vi.mock('../src/modules.host.generated.js', async () => ({
  HOST_MODULES: [(await import('./boards.js')).boards],
}));

const MIGRATED = ['0001_tables', 'boards_0001_tables', 'boards_0002_stamp'];
const databaseOf = (dataDir: string) => path.join(dataDir, 'imageprep.sqlite3');

/** `main` with an empty list of modules. */
async function withNone() {
  vi.resetModules();
  vi.doMock('../src/modules.host.generated.js', () => ({ HOST_MODULES: [] }));
  return import('./database-profile.js');
}

let app: EngineApp | undefined;
let server: Server | undefined;

async function serve(
  dataDir: string,
  installDir = path.join(tempDir(), 'shared'),
): Promise<ApiClient> {
  let handler: EngineApp['listener'] = (_req, res) => res.end();
  server = createServer((req, res) => handler(req, res));
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  app = await composeApp({
    launchToken: LAUNCH,
    mainToken: MAIN,
    allowedOrigin: 'app://imageprep',
    host: `127.0.0.1:${port}`,
    dataDir,
    installDir,
    secrets: SECRETS,
    env: 'desktop',
    log: () => {},
  });
  handler = app.listener;
  const client = connectServer(`http://127.0.0.1:${port}`, LAUNCH, MAIN);
  await client.signIn();
  return client;
}
async function stop(): Promise<void> {
  await app?.close();
  if (server) await new Promise((resolve) => server!.close(resolve));
  app = server = undefined;
}
afterEach(async () => {
  await stop();
  cleanup();
});

const ask = async (client: ApiClient, method: string, url: string, json?: Json) => {
  const r = await client.request({ method, path: url, auth: 'org', ...(json ? { json } : {}) });
  return { status: r.status, body: (r.body.length ? r.json() : null) as any };
};
const names = async (client: ApiClient) => (await ask(client, 'GET', '/api/v1/boards/')).body;
/** Draws a board and waits for the queue to have run it. */
async function draw(client: ApiClient, name: string): Promise<void> {
  expect((await ask(client, 'POST', '/api/v1/boards/', { name })).status).toBe(202);
  await vi.waitFor(async () => expect(await names(client)).toContain(name), limit(10_000));
}

describe('what a module brings to the composed app', () => {
  it('is opened with the app’s own things, and gets its routes, its table and its queue', async () => {
    const dataDir = tempDir();
    const client = await serve(dataDir);
    const env = opened.at(-1)!;
    expect([env.dataDir, env.tempRoot, env.env]).toEqual([
      dataDir,
      path.join(dataDir, 'tmp'),
      'desktop',
    ]);
    expect(env.pipelineSlots).toBeGreaterThanOrEqual(1);
    const label = 'boards';
    expect(env.deriveKey(label).equals(keyDeriver(SECRETS.SECRET_KEY)(label))).toBe(true);

    expect(appliedMigrations(databaseOf(dataDir))).toEqual(MIGRATED);
    await draw(client, 'first');
    await draw(client, 'second');
    expect(await names(client)).toEqual(['first', 'second']);
    // the guards are the app's
    expect((await client.request({ path: '/api/v1/boards/', auth: 'launch' })).status).toBe(401);
  });

  it('has a folder that every profile’s engine gives it, for this user alone', async () => {
    const shared = path.join(tempDir(), 'app', 'shared');
    const profiles = [tempDir(), tempDir()];
    for (const dataDir of profiles) {
      await serve(dataDir, shared);
      expect(opened.at(-1)!.installDir).toBe(shared);
      await stop();
    }
    // made by the first, used by the second
    expect(readdirSync(shared)).toEqual(['pens.json']);
    if (process.platform !== 'win32') expect(statSync(shared).mode & 0o777).toBe(0o700);
  });

  it('is not opened when that folder is not one: the start ends before the database is touched', async () => {
    const { dataDir, databasePath } = await profile();
    const before = readFileSync(databasePath);
    const taken = path.join(tempDir(), 'taken');
    writeFileSync(taken, 'a file in the way');
    const ended = await start(dataDir, { install_dir: taken });
    expect([ended.code, ended.ready]).toEqual([EXIT.dataDir, false]);
    expect(ended.log).toContain('the folder all profiles share is not a folder');
    expect(readFileSync(databasePath).equals(before)).toBe(true);
  });

  it('its option is in presets and jobs, its option set is offered, and both are listed', async () => {
    const client = await serve(tempDir());
    const list = (await ask(client, 'GET', '/api/v1/presets/')).body as any[];
    expect(list.filter((p) => p.stamp).map((p) => [p.name, p.is_system])).toEqual([
      ['Stamped', true],
    ]);
    const made = await ask(client, 'POST', '/api/v1/presets/', { name: 'Mine', stamp: true });
    expect(made).toMatchObject({ status: 201, body: { stamp: true } });
  });

  it('its kind of file comes in and is not shown; its rows are purged by the daily task', async () => {
    const dataDir = tempDir();
    const client = await serve(dataDir);
    const sketch = await client.bring('a.skt', Buffer.from('SKT1 a sketch'));
    expect(sketch).toMatchObject({
      status: 200,
      body: { content_type: 'image/x-sketch', is_sketch: true },
    });
    const shown = await ask(client, 'GET', `/api/v1/images/${sketch.body.id}/file/`);
    expect([shown.status, shown.body.code]).toEqual([415, 'sketch_original']);
    // a batch shows its pictures as the library does
    const batch = (await ask(client, 'POST', '/api/v1/batches/', { name: 'B' })).body;
    const inBatch = `/api/v1/batches/${batch.id}/images/`;
    await ask(client, 'POST', inBatch, { image_ids: [String(sketch.body.id)] });
    const [{ image }] = (await ask(client, 'GET', inBatch)).body.results;
    expect([image.is_sketch, image.file_url]).toEqual([true, null]);

    await draw(client, 'old');
    expect((await ask(client, 'DELETE', '/api/v1/boards/')).status).toBe(204);
    await vi.waitFor(() => expect(boardsIn(databaseOf(dataDir))).toEqual([]), limit(10_000));
  });
});

describe('a database with a module’s tables', () => {
  it('is started, backed up at the start, put back by the route, and started again', async () => {
    const dataDir = tempDir();
    await draw(await serve(dataDir), 'kept');
    await stop();
    expect(await start(dataDir)).toMatchObject({ code: EXIT.stopped, ready: true });
    const [saved] = readdirSync(backupsDir(dataDir));
    const backup = path.join(backupsDir(dataDir), saved!);
    expect(appliedMigrations(backup)).toEqual(MIGRATED);

    const client = await serve(dataDir);
    await draw(client, 'later');
    const answer = await client.request({
      method: 'POST',
      path: '/api/v1/library/restore/',
      auth: 'main',
      json: { path: backup },
    });
    expect([answer.status, answer.json()]).toEqual([200, { restored: true }]);
    await stop();
    expect(boardsIn(databaseOf(dataDir))).toEqual(['kept']);
    expect(await start(dataDir)).toMatchObject({ code: EXIT.stopped, ready: true });
    expect(await names(await serve(dataDir))).toEqual(['kept']);
  });

  it('is put back with the engine stopped too', async () => {
    const dataDir = tempDir();
    const databasePath = databaseOf(dataDir);
    await draw(await serve(dataDir), 'kept');
    await stop();
    const backup = await takeBackup({ databasePath, dataDir });
    change(databasePath, "update boards_board set name = 'lost'");
    expect(await restore(dataDir, path.basename(backup))).toMatchObject({ code: EXIT.stopped });
    expect(boardsIn(databasePath)).toEqual(['kept']);
    expect(await start(dataDir)).toMatchObject({ code: EXIT.stopped, ready: true });
  });

  it('gets them at a start, after a backup', async () => {
    // a profile with the engine's own tables, and its backup
    const { dataDir, databasePath, name } = await profile(MIGRATIONS);
    change(databasePath, "update accounts_organization set name = 'written since'");
    const first = await start(dataDir);
    expect(first).toMatchObject({ code: EXIT.stopped, ready: true });
    expect(first.steps).toContain('upgrading');
    expect(appliedMigrations(databasePath)).toEqual(MIGRATED);
    const backups = readdirSync(backupsDir(dataDir)).map((file) =>
      appliedMigrations(path.join(backupsDir(dataDir), file)),
    );
    expect(backups).toContainEqual(['0001_tables']);
    expect((await start(dataDir)).steps).not.toContain('upgrading');
    // that backup is taken back, and upgraded on the way in
    expect(await restore(dataDir, name)).toMatchObject({ code: EXIT.stopped });
    expect(appliedMigrations(databasePath)).toEqual(MIGRATED);
  });

  it('is neither started nor put back by an app that does not know one of its migrations, and stays as it is', async () => {
    const dataDir = tempDir();
    const databasePath = databaseOf(dataDir);
    expect((await start(dataDir)).ready).toBe(true);
    const backup = await takeBackup({ databasePath, dataDir });
    const before = readFileSync(databasePath);
    const kept = readdirSync(backupsDir(dataDir));

    const other = await withNone();
    expect(await other.start(dataDir)).toMatchObject({ code: EXIT.databaseNewer, ready: false });
    expect(await other.restore(dataDir, path.basename(backup))).toMatchObject({
      code: EXIT.databaseNewer,
    });
    expect(readFileSync(databasePath).equals(before)).toBe(true);
    expect(readdirSync(backupsDir(dataDir))).toEqual(kept);
  });
});
