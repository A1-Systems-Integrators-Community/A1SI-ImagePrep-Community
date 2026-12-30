// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  forwardToSidecar,
  inParts,
  isApiPath,
  isApiNavigation,
  isNavigation,
  resolveUiFile,
  serveUi,
} from '../../src/app-protocol';
import { contentSecurityPolicy } from '../../src/policy/csp';
import { onSocket } from './socket';

const directives = (csp: string) =>
  Object.fromEntries(
    csp.split('; ').map((d) => {
      const [name, ...values] = d.split(' ');
      return [name, values.join(' ')];
    }),
  );

describe('content security policy', () => {
  it('allows the app’s own origin only, and no script but its files', () => {
    expect(directives(contentSecurityPolicy())).toEqual({
      'default-src': "'none'",
      'script-src': "'self'",
      'style-src': "'self' 'unsafe-inline'",
      'img-src': "'self'",
      'connect-src': "'self'",
      'frame-src': "'none'",
      'object-src': "'none'",
      'base-uri': "'none'",
      'form-action': "'none'",
      'frame-ancestors': "'none'",
    });
  });
});

describe('app://imageprep', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'imageprep-ui-'));
  writeFileSync(path.join(root, 'index.html'), '<p>index</p>');
  writeFileSync(path.join(root, 'main.js'), 'export {};');
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('serves a file with the CSP', async () => {
    const response = await serveUi('app://imageprep/main.js', root);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/javascript');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('content-security-policy')).toBe(contentSecurityPolicy());
  });

  it('answers an SPA route with index.html and a missing file with 404', async () => {
    const route = await serveUi('app://imageprep/images/123', root);
    expect(await route.text()).toBe('<p>index</p>');
    expect((await serveUi('app://imageprep/gone.js', root)).status).toBe(404);
  });

  it('refuses another host', async () => {
    expect((await serveUi('app://other/main.js', root)).status).toBe(403);
  });

  it.each(['/..%2F..%2Fetc%2Fpasswd', '/%2e%2e%2fsecret.txt', '/bad%', '/a%00b.js'])(
    'keeps %s inside the folder',
    (pathname) => {
      expect(resolveUiFile(root, pathname)).toBeNull();
    },
  );
});

describe('API forwarding', () => {
  const backend = { socketPath: '/s', launchToken: 'L'.repeat(43), mainToken: 'M' };
  const engine = { session: backend, ready: async () => backend };
  type Sent = Parameters<NonNullable<Parameters<typeof forwardToSidecar>[2]>>[1];
  const gone = () => Object.assign(new Error('gone'), { code: 'ECONNRESET', syscall: 'read' });
  /** The engine never had it: too busy to take another connection, or away. */
  const shut = (code = 'ENOENT') => Object.assign(new Error(code), { code, syscall: 'connect' });

  it('sends only /api/ and /health/ to the sidecar', () => {
    expect(isApiPath('/api/v1/images/')).toBe(true);
    expect(isApiPath('/health/')).toBe(true);
    expect(isApiPath('/apix')).toBe(false);
    expect(isApiPath('/images')).toBe(false);
  });

  it('drops any token the page sent, and keeps the rest of the request', async () => {
    const seen: Sent[] = [];
    const send = async (_session: unknown, sent: Sent) => {
      seen.push(sent);
      return new Response('ok');
    };
    const url = 'app://imageprep/api/v1/images/?page=2';
    const headers = {
      'X-ImagePrep-Launch-Token': 'forged',
      'X-ImagePrep-Main-Token': 'forged',
      Authorization: 'Bearer s',
    };
    const answer = await forwardToSidecar(new Request(url, { headers }), engine, send);
    expect(await answer.text()).toBe('ok');
    expect(seen[0]).toMatchObject({ method: 'GET', path: '/api/v1/images/?page=2', body: null });
    expect(seen[0].headers).toEqual({ authorization: 'Bearer s' });
    await forwardToSidecar(new Request(url, { method: 'POST', body: '{"a":1}' }), engine, send);
    expect(seen[1].body?.toString()).toBe('{"a":1}');
    expect(seen[1].headers).toMatchObject({ 'content-length': '7' });
  });

  it('asks the engine on its socket with the launch token, and hands back what it says', async () => {
    let seen: IncomingHttpHeaders = {};
    const server = createServer((request, response) => {
      seen = request.headers;
      if (request.url === '/api/empty') return void response.writeHead(204).end();
      response.writeHead(200, { 'Content-Type': 'image/png', 'Set-Cookie': ['a=1', 'b=2'] });
      response.end(Buffer.from([1, 2, 3]));
    });
    const session = { ...backend, socketPath: await onSocket(server) };
    const there = { session, ready: async () => session };
    const answer = await forwardToSidecar(new Request('app://imageprep/api/x'), there);
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe('image/png');
    expect(answer.headers.getSetCookie()).toEqual(['a=1', 'b=2']);
    expect(answer.headers.has('connection')).toBe(false);
    expect([...new Uint8Array(await answer.arrayBuffer())]).toEqual([1, 2, 3]);
    expect(seen).toMatchObject({
      host: 'localhost',
      'x-imageprep-launch-token': backend.launchToken,
    });
    const empty = await forwardToSidecar(new Request('app://imageprep/api/empty'), there);
    expect([empty.status, empty.body]).toEqual([204, null]);
    server.close();
  });

  it('refuses a navigation with 403 and never reaches the sidecar', async () => {
    let called = false;
    const send = async () => {
      called = true;
      return new Response('ok');
    };
    const url = 'app://imageprep/api/v1/images/';
    const navigate = { mode: 'navigate', headers: new Headers() } as unknown as Request;
    expect(isNavigation(navigate)).toBe(true);
    for (const dest of ['document', 'iframe', 'frame']) {
      const request = new Request(url, { headers: { 'Sec-Fetch-Dest': dest } });
      expect((await forwardToSidecar(request, engine, send)).status).toBe(403);
    }
    const byMode = new Request(url, { headers: { 'Sec-Fetch-Mode': 'navigate' } });
    expect((await forwardToSidecar(byMode, engine, send)).status).toBe(403);
    expect(called).toBe(false);
    for (const dest of ['image', 'font', 'empty']) {
      const sub = new Request(url, { headers: { 'Sec-Fetch-Dest': dest } });
      expect((await forwardToSidecar(sub, engine, send)).status).toBe(200);
    }
  });

  it('flags only a frame navigation to an API path on the app origin', () => {
    expect(isApiNavigation('app://imageprep/api/v1/x', 'mainFrame')).toBe(true);
    expect(isApiNavigation('app://imageprep/health/', 'subFrame')).toBe(true);
    expect(isApiNavigation('app://imageprep/api/v1/x', 'xhr')).toBe(false);
    expect(isApiNavigation('app://imageprep/api/image', 'image')).toBe(false);
    expect(isApiNavigation('app://imageprep/images', 'mainFrame')).toBe(false);
    expect(isApiNavigation('https://other.test/api/x', 'mainFrame')).toBe(false);
    expect(isApiNavigation('not a url', 'mainFrame')).toBe(false);
    const dev = 'http://127.0.0.1:3005';
    expect(isApiNavigation(`${dev}/api/x`, 'mainFrame', dev)).toBe(true);
    expect(isApiNavigation(`${dev}/images`, 'mainFrame', dev)).toBe(false);
  });

  it('waits for an engine that is on its way: the page never hears that there is none', async () => {
    let arrive: (value: typeof backend) => void = () => {};
    const coming = { session: null, ready: () => new Promise<typeof backend>((r) => (arrive = r)) };
    let answered = false;
    const asked = forwardToSidecar(
      new Request('app://imageprep/api/x'),
      coming,
      async () => new Response('ok'),
    ).then((answer) => {
      answered = true;
      return answer;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(answered).toBe(false);
    arrive(backend);
    expect((await asked).status).toBe(200);
  });

  it('asks the next engine what the last one was reading when it ended', async () => {
    let tries = 0;
    const send = async () => {
      tries += 1;
      if (tries < 3) throw gone();
      return new Response('ok');
    };
    const answer = await forwardToSidecar(new Request('app://imageprep/api/x'), engine, send);
    expect([answer.status, tries]).toEqual([200, 3]);
  });

  it('never sends a write twice, unless the engine never had it, and says so in words', async () => {
    const write = () => new Request('app://imageprep/api/x', { method: 'POST', body: '{}' });
    let tries = 0;
    const cut = await forwardToSidecar(write(), engine, async () => {
      tries += 1;
      throw gone();
    });
    expect([cut.status, tries]).toEqual([503, 1]);
    expect(await cut.json()).toMatchObject({
      code: 'engine_restarted',
      detail: expect.stringMatching(/Check whether it was done/),
    });
    tries = 0;
    const later = await forwardToSidecar(write(), engine, async () => {
      tries += 1;
      if (tries < 5) throw shut(tries === 1 ? 'EAGAIN' : 'ECONNREFUSED');
      return new Response('ok');
    });
    expect([later.status, tries]).toEqual([200, 5]);
  });

  it('gives up on a request that ends every engine it is asked of, and on one of a closing app', async () => {
    let tries = 0;
    const answer = await forwardToSidecar(
      new Request('app://imageprep/api/x'),
      engine,
      async () => {
        tries += 1;
        throw gone();
      },
    );
    expect([answer.status, tries]).toEqual([503, 3]);
    const closing = { session: null, ready: async () => null };
    const last = await forwardToSidecar(new Request('app://imageprep/api/x'), closing);
    expect(await last.json()).toMatchObject({ code: 'engine_stopped' });
  });

  it('drops a request the page took back', async () => {
    const abort = new AbortController();
    abort.abort();
    const request = new Request('app://imageprep/api/x', { signal: abort.signal });
    const answer = await forwardToSidecar(request, engine, async () => {
      throw gone();
    });
    expect(await answer.json()).toMatchObject({ code: 'cancelled' });
  });

  it('asks again for a picture that was cut off half way, so that the page never has half of one', async () => {
    let asked = 0;
    const server = createServer((_request, response) => {
      asked += 1;
      response.writeHead(200, { 'Content-Length': 1000 });
      if (asked === 1) response.write(Buffer.alloc(400), () => response.destroy());
      else response.end(Buffer.alloc(1000, 7));
    });
    const session = { ...backend, socketPath: await onSocket(server) };
    const answer = await forwardToSidecar(new Request('app://imageprep/api/image'), {
      session,
      ready: async () => session,
    });
    expect((await answer.arrayBuffer()).byteLength).toBe(1000);
    expect(asked).toBe(2);
    server.close();
  });

  it('gives the page an answer in parts, and counts it as held until the page has it all', async () => {
    const whole = Buffer.alloc(600 * 1024, 7);
    const done = vi.fn();
    const reader = inParts(whole, done).getReader();
    const first = await reader.read();
    expect(first.value?.length).toBe(256 * 1024);
    // One that is never read stays held
    expect(done).not.toHaveBeenCalled();
    const rest = [await reader.read(), await reader.read(), await reader.read()];
    expect(rest.map(({ value }) => value?.length)).toEqual([256 * 1024, 88 * 1024, undefined]);
    expect(done).toHaveBeenCalledTimes(1);
    const left = vi.fn();
    await inParts(whole, left).cancel();
    expect(left).toHaveBeenCalledTimes(1);
    const empty = vi.fn();
    expect(await inParts(Buffer.alloc(0), empty).getReader().read()).toMatchObject({ done: true });
    expect(empty).toHaveBeenCalledTimes(1);
  });

  it('passes on an answer of no known size as it comes', async () => {
    const server = createServer((_request, response) => {
      response.write('first');
      setTimeout(() => response.end('last'), 100);
    });
    const session = { ...backend, socketPath: await onSocket(server) };
    const answer = await forwardToSidecar(new Request('app://imageprep/api/zip'), {
      session,
      ready: async () => session,
    });
    const reader = answer.body!.getReader();
    expect(Buffer.from((await reader.read()).value!).toString()).toBe('first');
    expect(Buffer.from((await reader.read()).value!).toString()).toBe('last');
    server.close();
  });

  it('refuses a body past the engine’s own limit without holding it, and a page that asks for ever', async () => {
    const body = 'x'.repeat(2_621_441);
    const big = new Request('app://imageprep/api/x', { method: 'POST', body });
    const answer = await forwardToSidecar(big, engine, async () => new Response('ok'));
    expect(answer.status).toBe(400);
    let arrive: (value: null) => void = () => {};
    const arrived = new Promise<null>((resolve) => (arrive = resolve));
    const coming = { session: null, ready: () => arrived };
    const asks = Array.from({ length: 501 }, () =>
      forwardToSidecar(new Request('app://imageprep/api/x'), coming),
    );
    expect(await (await asks[500]).json()).toMatchObject({ code: 'busy' });
    arrive(null);
    expect((await Promise.all(asks.slice(0, 500))).every((a) => a.status === 503)).toBe(true);
  });
});
