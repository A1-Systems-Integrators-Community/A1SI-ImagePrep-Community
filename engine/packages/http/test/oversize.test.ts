// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A body over the limit gets its 400 answer through a real socket (not only `inject`): the client is still sending
// when the answer is ready, so the server must drain what is left instead of closing on it (a reset hides the answer).
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LAUNCH_TOKEN, makeApp, type Api } from './helpers.js';

let api: Api;
let port: number;
beforeAll(async () => {
  api = await makeApp();
  await api.app.listen({ port: 0, host: '127.0.0.1' });
  port = (api.app.server.address() as { port: number }).port;
});
afterAll(async () => {
  await api.app.close();
});

function post(bytes: number): Promise<{ status: number; body: string; connection?: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/api/v1/local/setup/',
        headers: {
          host: '127.0.0.1:5000',
          'content-type': 'application/json',
          'content-length': bytes,
          'x-imageprep-launch-token': LAUNCH_TOKEN,
        },
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () =>
          resolve({ status: res.statusCode!, body, connection: res.headers.connection }),
        );
      },
    );
    req.on('error', reject);
    req.end(Buffer.alloc(bytes, 97));
  });
}

describe('an oversize body', () => {
  it('is answered with the 400 envelope every time, not a reset', async () => {
    for (let i = 0; i < 8; i++) {
      const r = await post(3_000_000);
      expect(r.status).toBe(400);
      expect(JSON.parse(r.body)).toEqual({ detail: 'The request body is too large.' });
    }
  });

  it('a body far past the limit is not drained for ever: the connection ends', async () => {
    const outcome = await post(40_000_000).then(
      (r) => r.status,
      (e: NodeJS.ErrnoException) => e.code,
    );
    expect([400, 'ECONNRESET', 'EPIPE']).toContain(outcome);
  });
});

describe("the drain's time cap", () => {
  let slow: Api;
  let slowPort: number;
  beforeAll(async () => {
    slow = await makeApp({ drain: { ms: 300 } });
    await slow.app.listen({ port: 0, host: '127.0.0.1' });
    slowPort = (slow.app.server.address() as { port: number }).port;
  });
  afterAll(async () => {
    await slow.app.close();
  });

  it('a client that stops sending is cut off when the time is up, with no answer', async () => {
    const started = Date.now();
    const outcome = await new Promise<string | number>((resolve) => {
      const req = http.request({
        host: '127.0.0.1',
        port: slowPort,
        method: 'POST',
        path: '/api/v1/local/setup/',
        headers: {
          host: '127.0.0.1:5000',
          'content-type': 'application/json',
          'content-length': 3_000_000,
          'x-imageprep-launch-token': LAUNCH_TOKEN,
        },
      });
      req.on('response', (res) => resolve(res.statusCode!));
      req.on('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? 'error'));
      req.write(Buffer.alloc(1000, 97)); // then nothing: the drain waits for bytes that never come
    });
    const elapsed = Date.now() - started;
    expect(['ECONNRESET', 'EPIPE']).toContain(outcome);
    // It waited out the drain (a slow machine only adds to this). A server that never cut the client off hangs the
    // promise above, which the test's own timeout ends: no upper bound on the time.
    expect(elapsed).toBeGreaterThanOrEqual(250);
  });
});
