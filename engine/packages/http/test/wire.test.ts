// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Nothing answers before the gate, proved on a real socket with raw bytes: app.inject and fetch cannot send a
// malformed URL, a duplicated header, a non-ASCII byte or an oversize header, and Fastify's router, its bad-URL
// handler and Node's parser could each answer before a hook runs. The gate covers all of it.
import { connect } from 'node:net';
import http from 'node:http';
import { inspect } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { argon2idHasher, createAuth } from '@imageprep/auth';
import { migrate, openDatabase } from '@imageprep/db';
import { checkContinue, createApp, makeLaunch } from '../src/index.js';
import { LAUNCH_TOKEN, ORIGIN, fastHasher, unusedJobs } from './helpers.js';

let server: http.Server;
let port = 0;
let host = '';
const lines: string[] = [];

beforeAll(async () => {
  server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port;
  host = `127.0.0.1:${port}`;
  const db = await openDatabase({ path: ':memory:' });
  migrate(db);
  void argon2idHasher;
  const config = {
    env: 'desktop' as const,
    dataDir: '/nowhere',
    installDir: '/nowhere/shared',
    secrets: { secretKey: 'k'.repeat(40) },
    secretsInFile: false,
    gitSha: 'x',
  };
  const app = await createApp({
    deps: {
      db,
      auth: createAuth({ db, hasher: fastHasher }),
      jobs: unusedJobs(),
      clock: { now: () => new Date() },
      config,
      log: (line) => lines.push(line),
    },
    launch: makeLaunch({ token: LAUNCH_TOKEN, hosts: [host], origins: [ORIGIN] }),
  });
  server.on('request', (request, response) => app.routing(request, response));
  server.on('checkContinue', checkContinue(app));
  server.on('clientError', (_e, socket) => socket.destroy());
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

/** Sends the bytes as they are and returns everything the server writes until it closes the connection. */
function raw(bytes: string | Buffer, wait = 300): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1');
    let data = '';
    socket.on('data', (d) => (data += d.toString('latin1')));
    socket.on('close', () => resolve(data));
    socket.on('error', () => undefined);
    socket.on('connect', () => socket.write(bytes));
    setTimeout(() => socket.destroy(), wait);
  });
}

const status = (answer: string) => Number(/^HTTP\/1\.1 (\d{3})/.exec(answer)?.[1] ?? 0);
const body = (answer: string) => answer.split('\r\n\r\n').slice(1).join('\r\n\r\n');
const request = (line: string, headers: string[], withHost = true) =>
  `${line}\r\n${withHost ? `Host: ${host}\r\n` : ''}${headers.join('\r\n')}${headers.length ? '\r\n' : ''}Connection: close\r\n\r\n`;
const token = `X-ImagePrep-Launch-Token: ${LAUNCH_TOKEN}`;

/** The gate's own refusal, or an empty 400/connection close: never a framework answer that names the request. */
function expectGateOrNothing(answer: string, echoed: string[] = []) {
  if (answer === '') return;
  const code = status(answer);
  if (code === 403) {
    expect(JSON.parse(body(answer))).toEqual({ code: 'launch_refused' });
  } else {
    expect(code).toBe(400);
    expect(body(answer).replace(/\r|\n|0/g, '')).toBe('');
  }
  for (const text of echoed) expect(answer).not.toContain(text);
}

describe('nothing answers before the gate', () => {
  it('refuses a malformed URL (GET /%zz) without echoing it', async () => {
    const answer = await raw(request('GET /%zz HTTP/1.1', []));
    expectGateOrNothing(answer, ['%zz']);
  });

  it('still refuses a malformed URL when the token is right: no framework 400 with the path', async () => {
    const answer = await raw(request('GET /%zz HTTP/1.1', [token]));
    expect(answer).not.toContain('zz');
  });

  it('refuses a malformed query string', async () => {
    expectGateOrNothing(await raw(request('GET /health/?a=%zz&b=%E0%A4%A HTTP/1.1', [])), ['%zz']);
  });

  it('refuses duplicated Host, Origin and token headers', async () => {
    expectGateOrNothing(
      await raw(
        `GET /health/ HTTP/1.1\r\nHost: ${host}\r\nHost: evil.example\r\n${token}\r\nConnection: close\r\n\r\n`,
      ),
    );
    expectGateOrNothing(
      await raw(
        request('GET /health/ HTTP/1.1', [
          token,
          `Origin: ${ORIGIN}`,
          'Origin: https://evil.example',
        ]),
      ),
    );
    expectGateOrNothing(
      await raw(request('GET /health/ HTTP/1.1', [token, 'X-ImagePrep-Launch-Token: wrong'])),
    );
    expectGateOrNothing(
      await raw(request('GET /health/ HTTP/1.1', ['X-ImagePrep-Launch-Token: wrong', token])),
    );
  });

  it('refuses a HEAD without a token', async () => {
    const answer = await raw(request('HEAD /health/ HTTP/1.1', []));
    expect(status(answer)).toBe(403);
  });

  it('refuses a request that says Expect: 100-continue without sending a continue', async () => {
    const answer = await raw(
      request('POST /api/v1/local/setup/ HTTP/1.1', [
        'Content-Type: application/json',
        'Content-Length: 30',
        'Expect: 100-continue',
      ]),
    );
    expect(answer).not.toContain('100 Continue');
    expectGateOrNothing(answer);
  });

  it('refuses an absolute-form request target, whatever its authority', async () => {
    for (const target of [`http://${host}/health/`, 'http://evil.example/health/']) {
      const answer = await raw(request(`GET ${target} HTTP/1.1`, []));
      expectGateOrNothing(answer, ['evil.example']);
    }
  });

  it('refuses //api and other odd paths', async () => {
    for (const target of [
      '//api/v1/user/me/',
      '//health/',
      '/./health/',
      '/health/../health/',
      '/%2e%2e/health/',
      '*',
    ]) {
      expectGateOrNothing(await raw(request(`GET ${target} HTTP/1.1`, [])), [target]);
    }
  });

  it('refuses /health without the trailing slash and without a token: 403, not the 301', async () => {
    const answer = await raw(request('GET /health HTTP/1.1', []));
    expect(status(answer)).toBe(403);
    expect(answer.toLowerCase()).not.toContain('location:');
  });

  it('still redirects it with the token (the redirect is inside the gate)', async () => {
    expect(status(await raw(request('GET /health HTTP/1.1', [token])))).toBe(301);
  });

  it('refuses a non-ASCII header byte, and a non-ASCII token', async () => {
    const bad = Buffer.concat([
      Buffer.from(`GET /health/ HTTP/1.1\r\nHost: ${host}\r\nX-Note: caf`),
      Buffer.from([0xe9, 0xff]),
      Buffer.from('\r\nConnection: close\r\n\r\n'),
    ]);
    expectGateOrNothing(await raw(bad));
    const tokenBytes = Buffer.concat([
      Buffer.from(`GET /health/ HTTP/1.1\r\nHost: ${host}\r\nX-ImagePrep-Launch-Token: t`),
      Buffer.from([0xc3, 0xa9]),
      Buffer.from('\r\nConnection: close\r\n\r\n'),
    ]);
    expectGateOrNothing(await raw(tokenBytes));
  });

  it('refuses an oversize header, and a request with no Host', async () => {
    expectGateOrNothing(
      await raw(request('GET /health/ HTTP/1.1', [`X-Big: ${'a'.repeat(70_000)}`])),
    );
    expectGateOrNothing(await raw(request('GET /health/ HTTP/1.1', [token], false)));
    expectGateOrNothing(await raw(`GET /health/ HTTP/1.0\r\n${token}\r\n\r\n`));
  });

  it('refuses garbage, a bare LF request and an unknown method', async () => {
    expectGateOrNothing(await raw('GARBAGE\r\n\r\n'));
    expectGateOrNothing(await raw(`GET /health/ HTTP/1.1\nHost: ${host}\n\n`));
    expectGateOrNothing(await raw(request('BREW /health/ HTTP/1.1', [])));
    expectGateOrNothing(await raw(request('TRACE /health/ HTTP/1.1', [])));
    expectGateOrNothing(await raw(request('CONNECT evil.example:443 HTTP/1.1', [])));
  });

  it('refuses a preflight that names a foreign origin, and an upgrade request', async () => {
    expectGateOrNothing(
      await raw(
        request('OPTIONS /health/ HTTP/1.1', [
          'Origin: https://evil.example',
          'Access-Control-Request-Method: GET',
        ]),
      ),
    );
    expectGateOrNothing(
      await raw(request('GET /health/ HTTP/1.1', ['Upgrade: websocket', 'Connection: Upgrade'])),
    );
  });

  it('refuses a chunked body with no token before reading it', async () => {
    const answer = await raw(
      request('POST /api/v1/local/setup/ HTTP/1.1', [
        'Content-Type: application/json',
        'Transfer-Encoding: chunked',
      ]) + '5\r\n{"a":\r\n',
    );
    expectGateOrNothing(answer);
  });
});

describe('what the server logs and holds', () => {
  it('logs the reason only for every refusal above', () => {
    for (const line of lines) expect(line).toMatch(/^[A-Za-z_ :]+$/);
    expect(lines.join('\n')).not.toContain(LAUNCH_TOKEN);
    expect(lines.join('\n')).not.toContain('zz');
  });

  it('keeps the app logger off: a URL with ?sig= is never serialised', async () => {
    const before = lines.length;
    const logged: string[] = [];
    const spy = (chunk: unknown) => logged.push(String(chunk));
    const write = process.stdout.write.bind(process.stdout);
    const writeErr = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((c: unknown) => (spy(c), true)) as typeof process.stdout.write;
    process.stderr.write = ((c: unknown) => (spy(c), true)) as typeof process.stderr.write;
    try {
      await raw(request('GET /api/v1/images/x/file/?sig=SECRETSIG HTTP/1.1', [token]));
      await raw(request('GET /api/v1/images/x/file/?sig=SECRETSIG HTTP/1.1', []));
    } finally {
      process.stdout.write = write;
      process.stderr.write = writeErr;
    }
    expect(logged.join('')).not.toContain('SECRETSIG');
    expect(lines.slice(before).join('\n')).not.toContain('SECRETSIG');
    expect(inspect(server)).toBeTruthy();
  });
});
