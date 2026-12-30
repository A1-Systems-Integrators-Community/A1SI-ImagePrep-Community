// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { MIGRATIONS, SchemaTooNew, withMigrations, type Db } from '@imageprep/db';
import { DATABASE_FILE, createEngineApp, type EngineAppConfig } from '../src/index.js';
import { fastHasher, unusedJobs } from './helpers.js';

const own = { migrations: MIGRATIONS };
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const config = (overrides: Partial<EngineAppConfig> = {}): EngineAppConfig => {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'imageprep-engine-'));
  dirs.push(dataDir);
  return {
    launchToken: 'L'.repeat(43),
    mainToken: 'M'.repeat(43),
    allowedOrigin: 'app://imageprep',
    host: '127.0.0.1:1',
    dataDir,
    installDir: path.join(dataDir, 'shared'),
    secrets: { SECRET_KEY: 'k'.repeat(40) },
    env: 'desktop',
    log: () => undefined,
    ...overrides,
  };
};

async function serve(app: Awaited<ReturnType<typeof createEngineApp>>) {
  const server = http.createServer(app.listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { port, stop: () => new Promise((resolve) => server.close(resolve)) };
}

describe('the engine app', () => {
  it('opens the database in the data folder, serves behind the gate and closes', async () => {
    const c = config();
    const app = await createEngineApp(c, {
      ...own,
      jobs: unusedJobs,
      hasher: fastHasher,
      gitSha: 'deadbee',
    });
    const { port, stop } = await serve(app);
    // the gate's host is the one in the config ('127.0.0.1:1'): this port is not it, so even the token is refused
    const headers = { 'x-imageprep-launch-token': c.launchToken };
    expect((await fetch(`http://127.0.0.1:${port}/health/`)).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${port}/health/`, { headers })).status).toBe(403);
    await stop();
    await app.close();
  });

  it('serves the exact host it was given', async () => {
    const probe = await new Promise<number>((resolve) => {
      const server = http.createServer().listen(0, '127.0.0.1', () => {
        const { port } = server.address() as { port: number };
        server.close(() => resolve(port));
      });
    });
    const c = config({ host: `127.0.0.1:${probe}` });
    const app = await createEngineApp(c, {
      ...own,
      jobs: unusedJobs,
      hasher: fastHasher,
      gitSha: 'deadbee',
    });
    const server = http.createServer(app.listener);
    await new Promise<void>((resolve) => server.listen(probe, '127.0.0.1', resolve));
    const headers = { 'x-imageprep-launch-token': c.launchToken, connection: 'close' };
    const health = await fetch(`http://127.0.0.1:${probe}/health/`, { headers });
    expect(await health.json()).toEqual({ status: 'ok', git_sha: 'deadbee' });
    const setup = await fetch(`http://127.0.0.1:${probe}/api/v1/local/setup/`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ password_protected: false }),
    });
    const { session } = (await setup.json()) as { session: { token: string } };
    const me = await fetch(`http://127.0.0.1:${probe}/api/v1/user/me/`, {
      headers: { ...headers, authorization: `Bearer ${session.token}` },
    });
    expect(me.status).toBe(200);
    await new Promise((resolve) => server.close(resolve));
    await app.close();

    // A second start with the same data folder signs the earlier session out, as a desktop start does.
    const again = await createEngineApp(c, { ...own, jobs: unusedJobs, hasher: fastHasher });
    const second = http.createServer(again.listener);
    await new Promise<void>((resolve) => second.listen(probe, '127.0.0.1', resolve));
    const stale = await fetch(`http://127.0.0.1:${probe}/api/v1/user/me/`, {
      headers: { ...headers, authorization: `Bearer ${session.token}` },
    });
    expect(stale.status).toBe(401);
    expect(((await stale.json()) as { code: string }).code).toBe('session_expired');
    await new Promise((resolve) => second.close(resolve));
    await again.close();
    expect(DATABASE_FILE).toBe('imageprep.sqlite3');
  });

  it('builds the queue it was given, in development too', async () => {
    const c = config({ env: 'development' });
    let built = 0;
    const app = await createEngineApp(c, {
      ...own,
      hasher: fastHasher,
      jobs: () => {
        built++;
        return unusedJobs();
      },
      routes: [],
    });
    expect(built).toBe(1);
    await app.close();
  });

  it('runs the migrations it is given: a module’s table is there before the queue and the routes are', async () => {
    const boards = { id: 'boards_0001_tables', sql: 'create table boards_board (id text)' };
    const c = config();
    const order: string[] = [];
    const count = async (db: Db) =>
      (await sql<{ n: number }>`select count(*) as n from boards_board`.execute(db)).rows[0]!.n;
    const app = await createEngineApp(c, {
      hasher: fastHasher,
      migrations: withMigrations([boards]),
      jobs: (db) => {
        void count(db).then((n) => order.push(`queue ${n}`));
        return unusedJobs();
      },
      routes: [async (_app, deps) => void order.push(`route ${await count(deps.db)}`)],
    });
    expect(order).toEqual(['queue 0', 'route 0']);
    await app.close();
    // without them the same database is a newer version's, and is left alone
    await expect(
      createEngineApp(c, { ...own, hasher: fastHasher, jobs: unusedJobs }),
    ).rejects.toThrow(SchemaTooNew);
  });

  it('closes the database and rethrows when it cannot start', async () => {
    const c = config();
    await expect(
      createEngineApp(
        { ...c, dataDir: path.join(c.dataDir, 'missing', 'deeper') },
        { ...own, jobs: unusedJobs },
      ),
    ).rejects.toThrow();
    await expect(
      createEngineApp(
        { ...c, launchToken: 'short' },
        { ...own, jobs: unusedJobs, hasher: fastHasher },
      ),
    ).rejects.toThrow('at least 32');
  });
});
