// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import {
  ApiClient,
  bootChild,
  bootServer,
  connectServer,
  type EngineFactory,
} from '../src/index.js';
import { png, gradient } from './helpers.js';

const FAKE = path.join(import.meta.dirname, 'fake-sidecar.mjs');

describe('bootServer and the stub', () => {
  it('boots on a random port with a private temp folder, and removes it on close', async () => {
    const a = await bootServer();
    const b = await bootServer();
    expect(a.port).not.toBe(b.port);
    expect(a.launchToken).not.toBe(b.launchToken);
    expect(a.launchToken).not.toBe(a.mainToken);
    if (process.platform !== 'win32') expect(fs.statSync(a.dataDir).mode & 0o777).toBe(0o700);
    const dir = a.dataDir;
    await a.close();
    await b.close();
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('keeps a data folder it was given', async () => {
    const dir = fs.mkdtempSync(path.join(await import('node:os').then((o) => o.tmpdir()), 'kept-'));
    const s = await bootServer({ dataDir: dir });
    await s.close();
    expect(fs.existsSync(dir)).toBe(true);
    fs.rmSync(dir, { recursive: true });
  });

  it('starts a factory with the options it needs', async () => {
    let seen: Record<string, unknown> = {};
    const factory: EngineFactory = async (options) => {
      seen = { ...options };
      const server = http.createServer((_, res) => res.end('ok')).listen(0, '127.0.0.1');
      await new Promise((r) => server.once('listening', r));
      return {
        port: (server.address() as { port: number }).port,
        close: () => new Promise((r) => server.close(() => r())),
      };
    };
    const s = await bootServer({ factory, start: 'desktop' });
    expect(seen).toMatchObject({ start: 'desktop' });
    expect((await s.client().request({ path: '/x', auth: 'none' })).text()).toBe('ok');
    await s.close();
  });

  it('answers the gate, signs in and keeps its account', async () => {
    const s = await bootServer();
    const c = s.client();
    expect((await c.request({ path: '/health/', auth: 'none' })).status).toBe(403);
    expect(
      (await c.request({ path: '/health/', auth: 'launch', headers: { Host: 'evil.example' } }))
        .status,
    ).toBe(403);
    expect(
      (
        await c.request({
          path: '/health/',
          auth: 'launch',
          headers: { Origin: 'http://localhost:3004' },
        })
      ).status,
    ).toBe(200);
    const preflight = await c.request({
      method: 'OPTIONS',
      path: '/api/v1/local/status/',
      auth: 'none',
      headers: { Origin: 'http://localhost:3004', 'Access-Control-Request-Method': 'GET' },
    });
    expect(preflight.status).toBe(204);
    expect((await c.request({ path: '/api/v1/user/me/', auth: 'launch' })).status).toBe(401);
    expect(
      (await c.request({ method: 'POST', path: '/api/v1/local/unlock/', auth: 'launch', json: {} }))
        .status,
    ).toBe(404);
    await c.signIn('Ada');
    const again = s.client();
    await again.signIn(); // the account exists now: unlock
    expect(
      (
        (await again.request({ path: '/api/v1/user/me/', auth: 'session' })).json() as {
          first_name: string;
        }
      ).first_name,
    ).toBe('Ada');
    await s.close();
  });

  it('imports, flips and serves a PNG, and refuses the malformed', async () => {
    const s = await bootServer({ start: 'desktop' });
    const c = s.client();
    await c.signIn();
    const none = await c.request({
      method: 'POST',
      path: '/api/v1/images/import/',
      auth: 'main',
      json: {},
    });
    expect(none.status).toBe(400);
    const img = (await c.bring('g.png', png(gradient(6, 4)))).body as { id: string };
    const noFormat = await c.request({
      method: 'POST',
      path: '/api/v1/jobs/',
      auth: 'org',
      json: { image_ids: [img.id] },
    });
    expect(noFormat.status).toBe(400);
    expect(
      (
        await c.request({
          method: 'POST',
          path: '/api/v1/jobs/',
          auth: 'org',
          json: { image_ids: ['x'], output_format: 'png', quality: 9 },
        })
      ).status,
    ).toBe(400);
    const job = (
      await c.request({
        method: 'POST',
        path: '/api/v1/jobs/',
        auth: 'org',
        json: { image_ids: [img.id], output_format: 'png', quality: 9 },
      })
    ).json() as { id: string };
    expect((await c.request({ path: `/api/v1/jobs/${job.id}/`, auth: 'org' })).status).toBe(200);
    expect(
      (await c.request({ path: '/api/v1/jobs/00000000-0000-4000-8000-000000000000/', auth: 'org' }))
        .status,
    ).toBe(404);
    expect((await c.request({ path: '/api/v1/nothing/', auth: 'org' })).status).toBe(404);
    const outs = (
      await c.request({ path: `/api/v1/images/${img.id}/outputs/`, auth: 'org' })
    ).json() as { id: string }[];
    const out = await c.request({
      path: `/api/v1/images/${img.id}/outputs/${outs[0]!.id}/file/`,
      auth: 'org',
    });
    expect(out.headers['content-type']).toBe('image/png');
    expect(out.headers['content-disposition']).toContain('_Custom (inline)_6x4.png');
    expect(
      (
        await c.request({
          path: `/api/v1/images/${img.id}/outputs/00000000-0000-4000-8000-000000000000/file/`,
          auth: 'org',
        })
      ).status,
    ).toBe(404);
    await s.close();
  });
});

describe('ApiClient', () => {
  it('refuses to send credentials it does not have', async () => {
    const c = new ApiClient({ baseUrl: 'http://127.0.0.1:1/', launchToken: 't' });
    expect(() => c.headersFor('session')).toThrow(/not signed in/);
    expect(() => c.headersFor('main')).toThrow(/no main token/);
    c.session = 's';
    expect(() => c.headersFor('org')).toThrow(/no organization/);
    c.org = '7';
    expect(c.headersFor('org')).toMatchObject({
      Authorization: 'Bearer s',
      'X-Organization-Id': '7',
    });
    expect(c.headersFor('none')).toEqual({});
  });

  it('sends the main token, times out and fails to connect clearly', async () => {
    const seen: Record<string, string | string[] | undefined>[] = [];
    const server = http.createServer((req, res) => {
      seen.push(req.headers);
      if (req.url === '/slow') return;
      res.setHeader('Set-Cookie', ['a=1', 'b=2']);
      res.end('{}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const c = connectServer(base, 'L', 'M');
    const ok = await c.request({
      path: '/x',
      auth: 'main',
      body: Buffer.from('raw'),
      contentType: 'text/plain',
    });
    expect(seen[0]).toMatchObject({
      'x-imageprep-launch-token': 'L',
      'x-imageprep-main-token': 'M',
      'content-type': 'text/plain',
    });
    expect(ok.headers['set-cookie']).toBe('a=1, b=2');
    const quick = new ApiClient({ baseUrl: base, launchToken: 'L', timeoutMs: 100 });
    await expect(quick.request({ path: '/slow' })).rejects.toThrow();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await expect(c.request({ path: '/x' })).rejects.toThrow();
  });

  it('records a reset on an oversize body as status 0, and rejects a reset on a small request', async () => {
    const server = http.createServer((req) => req.socket.destroy());
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const c = new ApiClient({
      baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
      launchToken: 'L',
    });
    const big = await c.request({ method: 'POST', path: '/x', body: Buffer.alloc(3_000_000) });
    expect(big.status).toBe(0);
    expect(big.text()).toBe('');
    expect(big.json()).toBeNull();
    await expect(
      c.request({ method: 'POST', path: '/x', body: Buffer.from('small') }),
    ).rejects.toThrow();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  it('fails a sign-in with no session in the answer', async () => {
    const server = http.createServer((_, res) => res.end(JSON.stringify({ exists: true })));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const c = new ApiClient({
      baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
      launchToken: 'L',
    });
    await expect(c.signIn()).rejects.toThrow(/sign-in failed/);
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  it('fails when the account has no organization', async () => {
    const server = http.createServer((req, res) => {
      if (req.url?.includes('status')) return void res.end(JSON.stringify({ exists: false }));
      if (req.url?.includes('setup'))
        return void res.end(JSON.stringify({ session: { token: 't' } }));
      res.end(JSON.stringify({ memberships: [] }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const c = new ApiClient({
      baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
      launchToken: 'L',
    });
    await expect(c.signIn()).rejects.toThrow(/no organization/);
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
});

describe('bootChild', () => {
  const base = {
    command: process.execPath,
    args: [FAKE, '--data-dir', '{dataDir}'],
    env: {} as Record<string, string>,
  };
  const info = async (s: Awaited<ReturnType<typeof bootChild>>) =>
    (await s.client().request({ path: '/', auth: 'none' })).json() as Record<string, unknown>;

  it('performs the shell handshake, passes secrets only on stdin, and stops the child with stdin EOF', async () => {
    // Set in the parent, so `env: false` below shows the launcher drops it.
    vi.stubEnv('ONLY_IN_THE_PARENT', 'set');
    onTestFinished(() => void vi.unstubAllEnvs());
    const s = await bootChild({
      ...base,
      secrets: { SECRET_KEY: 'k' },
      allowedOrigin: 'http://localhost:3004',
    });
    expect(await info(s)).toEqual({
      mode: 'shell',
      origin: 'http://localhost:3004',
      secrets: ['SECRET_KEY'],
      args: ['--data-dir', s.dataDir],
      data: 'set',
      env: false,
    });
    expect(s.start).toBe('desktop');
    const dir = s.dataDir;
    await s.close();
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('makes random secrets when it is given none', async () => {
    const s = await bootChild(base);
    expect((await info(s)).secrets).toEqual(['SECRET_KEY']);
    await s.close();
  });

  it('starts the development test launcher: a token file, a free port, no handshake', async () => {
    const s = await bootChild({ ...base, devTest: true });
    expect(s.start).toBe('development');
    const body = await info(s);
    expect(body).toMatchObject({ mode: 'dev-test', args: ['--data-dir', s.dataDir] });
    expect(body.tokenChars).toBe(s.launchToken.length);
    await s.close();
    expect(fs.existsSync(s.dataDir)).toBe(false);
    await expect(bootChild({ ...base, devTest: true, start: 'desktop' })).rejects.toThrow(
      /is no desktop start/,
    );
  });

  it('reports a child that dies before READY with its stderr', async () => {
    await expect(bootChild({ ...base, env: { FAKE_MODE: 'die' } })).rejects.toThrow(
      /exited with 3 before READY.*boom/s,
    );
  });

  it('times out a child that never prints READY', async () => {
    await expect(
      bootChild({ ...base, env: { FAKE_MODE: 'silent' }, readyTimeoutMs: 300 }),
    ).rejects.toThrow(/no READY line/);
  });

  it('escalates to SIGTERM and SIGKILL for a child that ignores stdin EOF and SIGTERM', async () => {
    const s = await bootChild({ ...base, env: { FAKE_MODE: 'stubborn' }, graceMs: 200 });
    await s.close();
    const t = await bootChild({
      ...base,
      devTest: true,
      env: { FAKE_MODE: 'stubborn' },
      graceMs: 200,
    });
    await t.close();
  });
});
