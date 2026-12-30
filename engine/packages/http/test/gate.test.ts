// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The launch gate: nothing is served without this
// launch's token, exact Host and allowed Origin, on every path, and the only exemption is a CORS preflight from an
// allowed origin.
import { inspect } from 'node:util';
import { beforeAll, describe, expect, it } from 'vitest';
import type { RouteModule } from '../src/index.js';
import {
  isPreflight,
  mainTokenOk,
  makeLaunch,
  refusal,
  requireMain,
  sameSecret,
} from '../src/index.js';
import {
  HOST,
  LAUNCH_TOKEN,
  MAIN_TOKEN,
  ORIGIN,
  call,
  json,
  makeApp,
  type Api,
} from './helpers.js';

const REFUSED = { code: 'launch_refused' };
const EVERY_PATH = [
  '/health/',
  '/health/live/',
  '/api/v1/local/status/',
  '/api/v1/local/setup/',
  '/api/v1/local/unlock/',
  '/api/v1/local/lock/',
  '/api/v1/user/me/',
  '/api/v1/images/',
  '/api/v1/images/00000000-0000-0000-0000-000000000000/file/',
  '/static/rest_framework/css/default.css',
  '/',
  '/nothing/',
  '/admin/',
  '/api/schema/',
  '/ws/jobs/',
  '/main-only/',
];

const mainOnly: RouteModule = (app) => {
  app.get('/main-only/', { preHandler: requireMain() }, async () => ({ ok: true }));
};

let api: Api;
beforeAll(async () => {
  api = await makeApp({ routes: [mainOnly] });
});

const refused = (response: {
  statusCode: number;
  body: string;
  headers: Record<string, unknown>;
}) => {
  expect(response.statusCode).toBe(403);
  expect(json(response)).toEqual(REFUSED);
  expect(response.headers['cache-control']).toBe('no-store');
};

describe('the gate is the first hook', () => {
  it('refuses every path and every method without the token, unknown paths and health included', async () => {
    for (const method of ['GET', 'POST', 'OPTIONS', 'HEAD', 'DELETE', 'PUT', 'PATCH'] as const) {
      for (const url of EVERY_PATH) {
        const response = await call(api.app, { method, url, token: null });
        expect(response.statusCode, `${method} ${url}`).toBe(403);
      }
    }
  });

  it('refuses before a body is read or parsed', async () => {
    const response = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/setup/',
      token: null,
      headers: { 'content-type': 'application/json' },
      payload: '{not json',
    });
    refused(response);
    const unsupported = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/setup/',
      token: null,
      headers: { 'content-type': 'text/plain' },
      payload: 'x',
    });
    refused(unsupported);
  });
});

describe('the token', () => {
  const wrong: [string, Record<string, string>][] = [
    ['empty', { 'x-imageprep-launch-token': '' }],
    ['wrong', { 'x-imageprep-launch-token': 'x'.repeat(43) }],
    ['longer', { 'x-imageprep-launch-token': `${LAUNCH_TOKEN}x` }],
    ['shorter', { 'x-imageprep-launch-token': LAUNCH_TOKEN.slice(0, -1) }],
    ['non-ascii', { 'x-imageprep-launch-token': `tokén-${'x'.repeat(40)}` }],
    ['astral', { 'x-imageprep-launch-token': '\u{1f600}' }],
    ['as-bearer', { authorization: `Bearer ${LAUNCH_TOKEN}` }],
    ['as-cookie', { cookie: `X-ImagePrep-Launch-Token=${LAUNCH_TOKEN}` }],
    ['the main token', { 'x-imageprep-launch-token': MAIN_TOKEN }],
  ];

  it.each(wrong)('is a 403, never a 500, when it is %s', async (_name, headers) => {
    refused(await call(api.app, { method: 'GET', url: '/health/live/', token: null, headers }));
  });

  it('is not read from the query string', async () => {
    for (const name of ['token', 'launch_token', 'X-ImagePrep-Launch-Token']) {
      refused(
        await call(api.app, {
          method: 'GET',
          url: `/health/live/?${name}=${LAUNCH_TOKEN}`,
          token: null,
        }),
      );
    }
  });

  it('passes when right, with or without an allowed origin', async () => {
    expect((await call(api.app, { method: 'GET', url: '/health/live/' })).statusCode).toBe(200);
    const withOrigin = await call(api.app, {
      method: 'GET',
      url: '/health/live/',
      headers: { origin: ORIGIN },
    });
    expect(withOrigin.statusCode).toBe(200);
    expect(withOrigin.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(withOrigin.headers['access-control-allow-credentials']).toBeUndefined();
    expect(withOrigin.headers['access-control-expose-headers']).toBe('Content-Disposition');
  });

  it('compares in constant time, whatever the lengths', () => {
    expect(sameSecret('abc', 'abc')).toBe(true);
    expect(sameSecret('abc', 'abd')).toBe(false);
    expect(sameSecret('', 'abc')).toBe(false);
    expect(sameSecret('abc', '')).toBe(false);
    expect(sameSecret('é', 'e')).toBe(false);
  });
});

describe('the origin', () => {
  it.each([
    'null',
    '',
    'https://evil.example',
    'app://imageprep.evil.example',
    'app://imageprep/',
    'APP://IMAGEPREP',
    'http://localhost:3004',
  ])('refuses %j even with the token', async (origin) => {
    refused(await call(api.app, { method: 'GET', url: '/health/live/', headers: { origin } }));
  });
});

describe('the host', () => {
  it.each([
    ['rebinding', 'evil.example'],
    ['added port', '127.0.0.1:5000:1'],
    ['wrong port', '127.0.0.1:5001'],
    ['case', 'LOCALHOST:5000'],
    ['localhost', 'localhost:5000'],
    ['no port', '127.0.0.1'],
    ['trailing dot', '127.0.0.1.:5000'],
    ['suffix', '127.0.0.1:5000.evil.example'],
    ['empty', ''],
  ])('refuses %s even with the token', async (_name, host) => {
    refused(await call(api.app, { method: 'GET', url: '/health/live/', headers: { host } }));
  });

  it('refuses a request with no Host', async () => {
    refused(
      await call(api.app, { method: 'GET', url: '/health/live/', headers: { host: undefined } }),
    );
  });

  it('answers the exact host', async () => {
    expect(HOST).toBe('127.0.0.1:5000');
    expect((await call(api.app, { method: 'GET', url: '/health/live/' })).statusCode).toBe(200);
  });
});

describe('the preflight', () => {
  const preflight = { origin: ORIGIN, 'access-control-request-method': 'POST' };

  it.each(['/api/v1/local/lock/', '/api/v1/images/bulk-delete/', '/health/', '/nothing/'])(
    'passes from an allowed origin and runs no route: %s',
    async (url) => {
      const response = await call(api.app, {
        method: 'OPTIONS',
        url,
        token: null,
        headers: preflight,
      });
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe('');
      expect(response.headers['access-control-allow-origin']).toBe(ORIGIN);
      expect(response.headers['access-control-allow-credentials']).toBeUndefined();
      const allowed = String(response.headers['access-control-allow-headers']);
      expect(allowed).toContain('x-organization-id');
      expect(allowed.toLowerCase()).not.toContain('x-imageprep');
      expect(response.headers['access-control-allow-methods']).toBe(
        'DELETE, GET, OPTIONS, PATCH, POST, PUT',
      );
    },
  );

  it.each([
    [
      'a foreign origin',
      { origin: 'https://evil.example', 'access-control-request-method': 'POST' },
      undefined,
    ],
    ['the null origin', { origin: 'null', 'access-control-request-method': 'POST' }, undefined],
    ['no origin', { 'access-control-request-method': 'POST' }, undefined],
    ['plain OPTIONS', { origin: ORIGIN }, undefined],
    ['a foreign host', preflight, 'evil.example'],
  ])('is refused for %s', async (_name, headers, host) => {
    refused(
      await call(api.app, {
        method: 'OPTIONS',
        url: '/api/v1/local/lock/',
        token: null,
        headers: { ...headers, ...(host ? { host } : {}) },
      }),
    );
  });

  it('is only an OPTIONS request', async () => {
    refused(
      await call(api.app, {
        method: 'POST',
        url: '/api/v1/local/setup/',
        token: null,
        headers: preflight,
      }),
    );
  });

  it('is recognized by isPreflight', () => {
    expect(
      isPreflight({
        method: 'OPTIONS',
        headers: { origin: ORIGIN, 'access-control-request-method': 'GET' },
      }),
    ).toBe(true);
    expect(
      isPreflight({
        method: 'GET',
        headers: { origin: ORIGIN, 'access-control-request-method': 'GET' },
      }),
    ).toBe(false);
  });
});

describe('the decision', () => {
  const launch = makeLaunch({ token: LAUNCH_TOKEN, hosts: [HOST], origins: [ORIGIN] });
  const ok = { host: HOST, 'x-imageprep-launch-token': LAUNCH_TOKEN };

  it('refuses everything while unconfigured', () => {
    expect(refusal(null, { method: 'GET', headers: ok })).toBe('unconfigured');
  });

  it('names a reason and no value', () => {
    expect(refusal(launch, { method: 'GET', headers: ok })).toBeNull();
    expect(refusal(launch, { method: 'GET', headers: { ...ok, host: 'x' } })).toBe('host');
    expect(refusal(launch, { method: 'GET', headers: { ...ok, origin: 'x' } })).toBe('origin');
    expect(refusal(launch, { method: 'GET', headers: { host: HOST } })).toBe('token_missing');
    expect(
      refusal(launch, { method: 'GET', headers: { ...ok, 'x-imageprep-launch-token': 'y' } }),
    ).toBe('token_wrong');
    // a header Node kept as a list: the first value counts
    expect(
      refusal(launch, {
        method: 'GET',
        headers: { host: [HOST], 'x-imageprep-launch-token': [LAUNCH_TOKEN] },
      }),
    ).toBeNull();
  });

  it('refuses a weak gate', () => {
    expect(() => makeLaunch({ token: 'short', hosts: ['a:1'], origins: [] })).toThrow(
      'at least 32',
    );
    expect(() => makeLaunch({ token: 'é'.repeat(40), hosts: ['a:1'], origins: [] })).toThrow(
      'ASCII',
    );
    expect(() => makeLaunch({ token: LAUNCH_TOKEN, hosts: [], origins: [] })).toThrow(
      'needs hosts',
    );
    expect(() => makeLaunch({ token: LAUNCH_TOKEN, hosts: ['a:1'], origins: ['null'] })).toThrow(
      'never allows the origin null',
    );
  });

  it('does not print its tokens', () => {
    const both = makeLaunch({
      token: LAUNCH_TOKEN,
      hosts: [HOST],
      origins: [],
      mainToken: MAIN_TOKEN,
    });
    for (const text of [
      JSON.stringify(both),
      inspect(both, { showHidden: false }),
      String(Object.values(both)),
    ]) {
      expect(text).not.toContain(LAUNCH_TOKEN);
      expect(text).not.toContain(MAIN_TOKEN);
    }
  });
});

describe('the log', () => {
  it('names the reason only, never what was sent', async () => {
    const own = await makeApp();
    const sent = `sent-${'z'.repeat(40)}`;
    await call(own.app, {
      method: 'GET',
      url: '/health/live/',
      token: null,
      headers: { 'x-imageprep-launch-token': sent },
    });
    await call(own.app, { method: 'GET', url: '/health/live/', headers: { host: 'evil.example' } });
    await call(own.app, {
      method: 'GET',
      url: '/health/live/',
      headers: { origin: 'https://evil.example' },
    });
    expect(own.lines).toEqual(
      ['token_wrong', 'host', 'origin'].map((r) => `Request refused by the launch gate: ${r}`),
    );
    const text = own.lines.join('\n');
    expect(text).not.toContain(sent);
    expect(text).not.toContain(LAUNCH_TOKEN);
    expect(text).not.toContain('evil');
  });
});

describe('the main-process token', () => {
  it('is required by the guard and compared like the launch token', async () => {
    const headers = { 'x-imageprep-main-token': MAIN_TOKEN };
    expect((await call(api.app, { method: 'GET', url: '/main-only/', headers })).statusCode).toBe(
      200,
    );
    for (const bad of [
      {},
      { 'x-imageprep-main-token': 'x' },
      { 'x-imageprep-main-token': '' },
      { 'x-imageprep-main-token': LAUNCH_TOKEN },
    ]) {
      const response = await call(api.app, { method: 'GET', url: '/main-only/', headers: bad });
      expect(response.statusCode).toBe(403);
      expect(json(response)).toEqual({ detail: "This route is for the app's main process only." });
    }
  });

  it('refuses everyone when no main token was given (development)', async () => {
    const dev = await makeApp({ routes: [mainOnly], mainToken: '' });
    const response = await call(dev.app, {
      method: 'GET',
      url: '/main-only/',
      headers: { 'x-imageprep-main-token': '' },
    });
    expect(response.statusCode).toBe(403);
    expect(mainTokenOk(dev.launch, { method: 'GET', headers: {} })).toBe(false);
    expect(
      mainTokenOk(null, { method: 'GET', headers: { 'x-imageprep-main-token': MAIN_TOKEN } }),
    ).toBe(false);
  });

  it('is not the launch gate: the launch token is still needed', async () => {
    refused(
      await call(api.app, {
        method: 'GET',
        url: '/main-only/',
        token: null,
        headers: { 'x-imageprep-main-token': MAIN_TOKEN },
      }),
    );
  });
});
