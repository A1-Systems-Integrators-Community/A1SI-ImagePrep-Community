// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What no other test of this package covers: the JSON-only surface, CORS,
// a failing `/health/` and "a file link's `?sig=` never reaches a log line"
// (the engine has no redaction filter: it logs no URL, header or name, so the test reads every line the app wrote while
// it served requests that carry a signature).
import { describe, expect, it } from 'vitest';
import type { RouteModule } from '../src/index.js';
import { ORIGIN, call, json, makeApp } from './helpers.js';

const API = '/api/v1/user/me/';

describe('JSON only (the engine never renders HTML)', () => {
  it('answers a client that asks only for text/html with a 406 in JSON, and everything else as JSON', async () => {
    const { app } = await makeApp();
    const html = await call(app, { method: 'GET', url: API, headers: { accept: 'text/html' } });
    expect(html.statusCode).toBe(406);
    expect(html.headers['content-type']).toMatch(/^application\/json/);
    expect(json(html).code).toBeUndefined();
    // Browsers and crawlers send */*, which JSON matches: the 401 of an anonymous request, never a 406.
    const browser = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
    for (const accept of ['*/*', browser]) {
      const res = await call(app, { method: 'GET', url: API, headers: { accept } });
      expect([res.statusCode, res.headers['content-type']], accept).toEqual([
        401,
        expect.stringMatching(/^application\/json/),
      ]);
    }
    const none = await call(app, { method: 'GET', url: API });
    expect(none.statusCode).toBe(401);
  });
});

describe('CORS: what the app, on its own origin, may read', () => {
  it.each(['/health/live/', API])(
    'lets the app origin read Content-Disposition from %s, an error response included',
    async (url) => {
      const { app } = await makeApp();
      const res = await call(app, { method: 'GET', url, headers: { origin: ORIGIN } });
      expect(res.headers['access-control-allow-origin']).toBe(ORIGIN);
      const exposed = String(res.headers['access-control-expose-headers'])
        .split(',')
        .map((h) => h.trim().toLowerCase());
      expect(exposed).toContain('content-disposition');
    },
  );

  it('gives another origin no CORS header at all (the gate refuses it first)', async () => {
    const { app } = await makeApp();
    const res = await call(app, {
      method: 'GET',
      url: '/health/live/',
      headers: { origin: 'https://elsewhere.example.test' },
    });
    expect(res.statusCode).toBe(403);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    expect(res.headers['access-control-expose-headers']).toBeUndefined();
  });
});

describe('/health/', () => {
  it('is ok with a working database, and says where it came from', async () => {
    const { app } = await makeApp();
    const res = await call(app, { method: 'GET', url: '/health/' });
    expect(res.statusCode).toBe(200);
    expect(json(res)).toEqual({ status: 'ok', git_sha: 'abc123' });
  });

  it('names the database when it fails, never the error, in the answer or the log', async () => {
    const { app, db, lines } = await makeApp();
    await db.destroy();
    const res = await call(app, { method: 'GET', url: '/health/' });
    expect(res.statusCode).toBe(503);
    expect(json(res)).toEqual({
      status: 'degraded',
      errors: { database: 'unreachable' },
      git_sha: 'abc123',
    });
    const logged = lines.filter((l) => l.startsWith('Health check: database unreachable: '));
    expect(logged).toHaveLength(1);
    // the class name only: the driver's own words are not repeated
    expect(logged[0]).toMatch(/: [A-Za-z]+$/);
    expect(res.body).not.toMatch(/destroyed|sqlite|driver/i);
  });
});

describe('a file link signature never reaches a log line', () => {
  const SIG = '1700000000:abcdefSIGVALUE';
  const boom: RouteModule = (app) => {
    app.get('/api/v1/images/:id/file/', async () => {
      throw new Error(`could not read /api/v1/images/x/file/?sig=${SIG}`);
    });
  };

  it('holds for a refusal, an unknown path, an error in a route and a rejected request', async () => {
    const { app, lines } = await makeApp({ routes: [boom] });
    const path = `/api/v1/images/x/file/?sig=${SIG}`;
    await call(app, { method: 'GET', url: path }); // the route that throws
    await call(app, { method: 'GET', url: `/api/v1/nothing/?sig=${SIG}` }); // an unknown path
    await call(app, { method: 'GET', url: path, token: null }); // the gate
    await call(app, { method: 'GET', url: path, headers: { host: 'evil.example:80' } });
    await call(app, {
      method: 'GET',
      url: path,
      headers: { origin: 'https://elsewhere.example.test' },
    });
    await call(app, { method: 'POST', url: `/api/v1/local/setup/?sig=${SIG}`, payload: '{' });
    expect(lines.length).toBeGreaterThan(0); // the gate and the error did log
    for (const line of lines) {
      expect(line, line).not.toContain('SIGVALUE');
      expect(line, line).not.toContain('sig=');
    }
  });
});
