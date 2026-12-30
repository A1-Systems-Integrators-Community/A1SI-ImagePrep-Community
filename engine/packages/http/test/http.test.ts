// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The app's behaviour behind the gate: health, the error bodies, headers, JSON only, the guards and the account's
// endpoints.
import { connect } from 'node:net';
import { describe, expect, it } from 'vitest';
import { HttpError } from '@imageprep/contract';
import { z } from 'zod';
import { createApp, parse, requireOrg, requireSession, type RouteModule } from '../src/index.js';
import { HOST, LAUNCH_TOKEN, call, json, makeApp, signIn } from './helpers.js';

const probes: RouteModule = (app, deps) => {
  app.get('/boom/', async () => {
    throw new Error('secret path /Users/someone');
  });
  app.get('/refused/', async () => {
    throw new HttpError(403, 'not_today', 'Not today.', { until: 'tomorrow' });
  });
  app.get('/plain/', async () => {
    throw new HttpError(409, null, 'Plain.');
  });
  app.post('/echo/', async (request) => parse(z.object({}).passthrough(), request.body));
  app.get('/mine/', { preHandler: [requireSession(deps), requireOrg(deps)] }, async (request) => ({
    org: request.org,
    user: request.principal?.userId,
  }));
  app.get('/odd/:thing/', async () => ({ ok: true }));
  app.get('/tooclever/', async (_request, reply) => reply.code(418).send({ detail: 'teapot' }));
};

describe('health', () => {
  it('answers ok with the build, and live', async () => {
    const { app } = await makeApp();
    const health = await call(app, { method: 'GET', url: '/health/' });
    expect(health.statusCode).toBe(200);
    expect(json(health)).toEqual({ status: 'ok', git_sha: 'abc123' });
    expect(json(await call(app, { method: 'GET', url: '/health/live/' }))).toEqual({
      status: 'ok',
      git_sha: 'abc123',
    });
  });

  it('is 503 naming the dependency, never the error', async () => {
    const api = await makeApp();
    await api.db.destroy();
    const response = await call(api.app, { method: 'GET', url: '/health/' });
    expect(response.statusCode).toBe(503);
    expect(json(response)).toEqual({
      status: 'degraded',
      errors: { database: 'unreachable' },
      git_sha: 'abc123',
    });
    expect(api.lines).toHaveLength(1);
    expect(api.lines[0]).toMatch(/^Health check: database unreachable: \w+$/);
  });

  it('needs no credentials and ignores a stale session token', async () => {
    const { app } = await makeApp();
    const response = await call(app, {
      method: 'GET',
      url: '/health/',
      headers: { authorization: 'Bearer nonsense' },
    });
    expect(response.statusCode).toBe(200);
  });
});

describe('headers', () => {
  it('sends nosniff and the rest, and no X-Powered-By', async () => {
    const { app } = await makeApp();
    const response = await call(app, { method: 'GET', url: '/health/' });
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.headers['referrer-policy']).toBe('same-origin');
    expect(response.headers['cross-origin-opener-policy']).toBe('same-origin');
    expect(response.headers['x-powered-by']).toBeUndefined();
    expect(response.headers['content-type']).toContain('application/json');
  });
});

describe('errors', () => {
  it('answers a missing route with a JSON detail', async () => {
    const { app } = await makeApp({ routes: [probes] });
    const response = await call(app, { method: 'GET', url: '/nothing/' });
    expect(response.statusCode).toBe(404);
    expect(json(response)).toEqual({ detail: 'Not found.' });
  });

  it('answers a path that exists under another method with 405 and Allow', async () => {
    const { app } = await makeApp({ routes: [probes] });
    const response = await call(app, { method: 'DELETE', url: '/api/v1/user/me/' });
    expect(response.statusCode).toBe(405);
    expect(json(response)).toEqual({ detail: 'Method "DELETE" not allowed.' });
    expect(response.headers.allow).toBe('GET, HEAD, OPTIONS, PATCH');
    expect(response.headers['content-type']).toContain('application/json');
  });

  it('redirects a GET without the trailing slash', async () => {
    const { app } = await makeApp();
    const response = await call(app, { method: 'GET', url: '/health?x=1' });
    expect(response.statusCode).toBe(301);
    expect(response.headers.location).toBe('/health/?x=1');
    expect((await call(app, { method: 'POST', url: '/api/v1/local/status' })).statusCode).toBe(301);
  });

  it('refuses another API version under a route that exists', async () => {
    const { app } = await makeApp();
    const response = await call(app, { method: 'GET', url: '/api/v2/local/status/' });
    expect(response.statusCode).toBe(404);
    expect(json(response)).toEqual({ detail: 'Invalid version in URL path.' });
    expect(json(await call(app, { method: 'GET', url: '/api/v2/nothing/' }))).toEqual({
      detail: 'Not found.',
    });
  });

  it('sends an HttpError with its code, extras and headers', async () => {
    const { app } = await makeApp({ routes: [probes] });
    const coded = await call(app, { method: 'GET', url: '/refused/' });
    expect(coded.statusCode).toBe(403);
    expect(json(coded)).toEqual({ detail: 'Not today.', code: 'not_today', until: 'tomorrow' });
    const plain = await call(app, { method: 'GET', url: '/plain/' });
    expect([plain.statusCode, json(plain)]).toEqual([409, { detail: 'Plain.' }]);
  });

  it('hides an unexpected error: a 500 with no message, and the class in the log', async () => {
    const api = await makeApp({ routes: [probes] });
    const response = await call(api.app, { method: 'GET', url: '/boom/' });
    expect(response.statusCode).toBe(500);
    expect(json(response)).toEqual({ detail: 'A server error occurred.' });
    expect(api.lines).toEqual(['Unhandled error in a request: Error']);
    expect(response.body).not.toContain('/Users');
  });

  it('keeps a handled client status', async () => {
    const { app } = await makeApp({ routes: [probes] });
    expect((await call(app, { method: 'GET', url: '/tooclever/' })).statusCode).toBe(418);
  });
});

describe('JSON only', () => {
  const post = (
    app: Parameters<typeof call>[0],
    headers: Record<string, string>,
    payload: string,
  ) => call(app, { method: 'POST', url: '/echo/', headers, payload });

  it('parses JSON, and an empty body is an empty object', async () => {
    const { app } = await makeApp({ routes: [probes] });
    const ok = await post(app, { 'content-type': 'application/json' }, '{"a":1}');
    expect(json(ok)).toEqual({ a: 1 });
    expect(
      json(await post(app, { 'content-type': 'application/json; charset=utf-8' }, '')),
    ).toEqual({});
  });

  it('refuses other media types with 415 and a message', async () => {
    const { app } = await makeApp({ routes: [probes] });
    for (const type of [
      'text/plain',
      'application/x-www-form-urlencoded',
      'multipart/form-data; boundary=x',
    ]) {
      const response = await post(app, { 'content-type': type }, 'a=b');
      expect(response.statusCode).toBe(415);
      expect(json(response)).toEqual({
        detail: `Unsupported media type "${type.split(';')[0]}" in request.`,
      });
    }
  });

  it('refuses a body that is not JSON without echoing it', async () => {
    const { app } = await makeApp({ routes: [probes] });
    const response = await post(app, { 'content-type': 'application/json' }, '{"secret": nope');
    expect(response.statusCode).toBe(400);
    expect(json(response)).toEqual({ detail: 'JSON parse error - Expecting value.' });
    expect(response.body).not.toContain('secret');
  });

  it('refuses a body over the limit', async () => {
    const { app } = await makeApp({ routes: [probes] });
    const response = await post(
      app,
      { 'content-type': 'application/json' },
      JSON.stringify({ x: 'a'.repeat(2_700_000) }),
    );
    expect(response.statusCode).toBe(400);
    expect(json(response)).toEqual({ detail: 'The request body is too large.' });
  });
});

describe('a malformed request', () => {
  it('is answered with a bare 400, and the connection closes', async () => {
    const api = await makeApp();
    await api.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = api.app.server.address() as { port: number };
    const text = await new Promise<string>((resolve) => {
      const socket = connect(port, '127.0.0.1');
      let data = '';
      socket.on('data', (d) => (data += d));
      socket.on('close', () => resolve(data));
      socket.on('connect', () => socket.write('GARBAGE\r\n\r\n'));
    });
    expect(text.startsWith('HTTP/1.1 400 Bad Request')).toBe(true);
    expect(text).not.toContain(LAUNCH_TOKEN);
    await api.app.close();
  });
});

describe('the local account', () => {
  it('reports status before and after setup, no-store', async () => {
    const api = await makeApp();
    const before = await call(api.app, { method: 'GET', url: '/api/v1/local/status/' });
    expect(json(before)).toEqual({
      exists: false,
      password_protected: false,
      retry_after: 0,
      secrets_in_file: false,
    });
    expect(before.headers['cache-control']).toBe('no-store');
    await signIn(api);
    expect(json(await call(api.app, { method: 'GET', url: '/api/v1/local/status/' })).exists).toBe(
      true,
    );
  });

  it('sets up with 201 and a session, and a recovery code with a password only', async () => {
    const api = await makeApp();
    const response = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/setup/',
      payload: { password_protected: true, password: 'correct horse', name: 'Studio' },
    });
    expect(response.statusCode).toBe(201);
    expect(response.headers['cache-control']).toBe('no-store');
    const data = json(response);
    expect(Object.keys(data)).toEqual(['session', 'recovery_code']);
    expect(Object.keys(data.session)).toEqual(['expires_at', 'idle_minutes', 'token']);
    expect(data.recovery_code).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{4}){5}$/);
  });

  it.each([
    [{}, { password_protected: ['This field is required.'] }],
    [{ password_protected: 'maybe' }, { password_protected: ['Must be a valid boolean.'] }],
    [{ password_protected: null }, { password_protected: ['This field may not be null.'] }],
    [
      { password_protected: false, name: 'x'.repeat(101) },
      { name: ['Ensure this field has no more than 100 characters.'] },
    ],
    [{ password_protected: false, password: [1] }, { password: ['Not a valid string.'] }],
    [[1], { non_field_errors: ['Invalid data. Expected a dictionary, but got list.'] }],
  ])('refuses the body %j with field errors', async (payload, expected) => {
    const api = await makeApp();
    const response = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/setup/',
      payload: payload as never,
    });
    expect(response.statusCode).toBe(400);
    expect(json(response)).toEqual(expected);
  });

  it('names the type of a body that is not an object', async () => {
    const api = await makeApp();
    for (const [payload, type] of [
      ['"text"', 'str'],
      ['5', 'int'],
      ['1.5', 'float'],
      ['true', 'bool'],
    ]) {
      const response = await call(api.app, {
        method: 'POST',
        url: '/api/v1/local/setup/',
        headers: { 'content-type': 'application/json' },
        payload,
      });
      expect(json(response)).toEqual({
        non_field_errors: [`Invalid data. Expected a dictionary, but got ${type}.`],
      });
    }
  });

  it.each([
    [{ password_protected: true }, 'password_required'],
    [{ password_protected: false, password: 'abc' }, 'password_not_expected'],
    [{ password_protected: true, password: 'short' }, 'weak_password'],
  ])('refuses %j with the code %s', async (payload, code) => {
    const api = await makeApp();
    const response = await call(api.app, { method: 'POST', url: '/api/v1/local/setup/', payload });
    expect(response.statusCode).toBe(400);
    expect(json(response).code).toBe(code);
  });

  it('closes setup once there is an account, 409', async () => {
    const api = await makeApp();
    await signIn(api);
    const response = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/setup/',
      payload: { password_protected: false },
    });
    expect([response.statusCode, json(response)]).toEqual([
      409,
      { detail: 'The account is already set up.', code: 'account_exists' },
    ]);
  });

  it('unlocks, and says no_account before setup', async () => {
    const api = await makeApp();
    const none = await call(api.app, { method: 'POST', url: '/api/v1/local/unlock/', payload: {} });
    expect([none.statusCode, json(none).code]).toEqual([409, 'no_account']);
    await signIn(api, { password_protected: true, password: 'correct horse' });
    const wrong = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/unlock/',
      payload: { password: 'nope' },
    });
    expect([wrong.statusCode, json(wrong)]).toEqual([
      400,
      { detail: "That password isn't right.", code: 'wrong_password' },
    ]);
    const right = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/unlock/',
      payload: { password: 'correct horse' },
    });
    expect(right.statusCode).toBe(200);
    expect(json(right).session.token).toBeTruthy();
  });

  it('answers 429 with Retry-After and the wait in the body', async () => {
    const api = await makeApp();
    await signIn(api, { password_protected: true, password: 'correct horse' });
    for (let i = 0; i < 5; i++) {
      await call(api.app, {
        method: 'POST',
        url: '/api/v1/local/unlock/',
        payload: { password: 'nope' },
      });
    }
    const response = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/unlock/',
      payload: { password: 'correct horse' },
    });
    expect(response.statusCode).toBe(429);
    expect(response.headers['retry-after']).toBe('5');
    expect(json(response)).toEqual({
      detail: 'Too many attempts. Wait, then try again.',
      code: 'too_many_attempts',
      retry_after: 5,
    });
    expect(
      json(await call(api.app, { method: 'GET', url: '/api/v1/local/status/' })).retry_after,
    ).toBe(5);
  });

  it('recovers with the code and signs the new session in', async () => {
    const api = await makeApp();
    const { data } = await signIn(api, { password_protected: true, password: 'correct horse' });
    const weak = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/recover/',
      payload: { recovery_code: data.recovery_code, new_password: 'x' },
    });
    expect(json(weak).code).toBe('weak_password');
    const response = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/recover/',
      payload: { recovery_code: data.recovery_code, new_password: 'a brand new pass' },
    });
    expect(response.statusCode).toBe(200);
    expect(Object.keys(json(response))).toEqual(['session', 'recovery_code']);
    const missing = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/recover/',
      payload: {},
    });
    expect(json(missing)).toEqual({
      recovery_code: ['This field is required.'],
      new_password: ['This field is required.'],
    });
  });

  it('ignores a stale token on the signed-out endpoints', async () => {
    const api = await makeApp();
    const response = await call(api.app, {
      method: 'GET',
      url: '/api/v1/local/status/',
      headers: { authorization: 'Bearer stale' },
    });
    expect(response.statusCode).toBe(200);
  });

  it.each([
    ['POST', '/api/v1/local/lock/'],
    ['POST', '/api/v1/local/activity/'],
    ['POST', '/api/v1/local/password/'],
    ['POST', '/api/v1/local/recovery-code/'],
    ['GET', '/api/v1/local/settings/'],
    ['POST', '/api/v1/local/settings/'],
    ['GET', '/api/v1/user/me/'],
    ['PATCH', '/api/v1/user/me/'],
  ] as const)('needs a session: %s %s', async (method, url) => {
    const api = await makeApp();
    const none = await call(api.app, { method, url, payload: method === 'GET' ? undefined : {} });
    expect(none.statusCode).toBe(401);
    expect(none.headers['www-authenticate']).toBe('Bearer');
    expect(json(none)).toEqual({ detail: 'Authentication credentials were not provided.' });
    const bad = await call(api.app, {
      method,
      url,
      headers: { authorization: 'Bearer nonsense' },
      payload: method === 'GET' ? undefined : {},
    });
    expect(bad.statusCode).toBe(401);
    expect(json(bad)).toEqual({
      detail: 'Your session has ended. Unlock again.',
      code: 'session_expired',
    });
  });

  it('locks (204) and the session ends', async () => {
    const api = await makeApp();
    const { auth } = await signIn(api);
    const lock = await call(api.app, { method: 'POST', url: '/api/v1/local/lock/', headers: auth });
    expect(lock.statusCode).toBe(204);
    expect(lock.body).toBe('');
    expect(lock.headers['cache-control']).toBe('no-store');
    expect(
      (await call(api.app, { method: 'GET', url: '/api/v1/user/me/', headers: auth })).statusCode,
    ).toBe(401);
  });

  it('moves the idle timeout on activity only', async () => {
    const api = await makeApp();
    const { auth } = await signIn(api, { password_protected: true, password: 'correct horse' });
    api.clock.advance(14 * 60_000);
    expect(
      (await call(api.app, { method: 'POST', url: '/api/v1/local/activity/', headers: auth }))
        .statusCode,
    ).toBe(204);
    api.clock.advance(14 * 60_000);
    expect(
      (await call(api.app, { method: 'GET', url: '/api/v1/local/settings/', headers: auth }))
        .statusCode,
    ).toBe(200);
    api.clock.advance(2 * 60_000);
    expect(
      (await call(api.app, { method: 'GET', url: '/api/v1/local/settings/', headers: auth }))
        .statusCode,
    ).toBe(401);
  });

  it('changes the password, the recovery code and the settings', async () => {
    const api = await makeApp();
    const { auth } = await signIn(api, { password_protected: true, password: 'correct horse' });
    const noCurrent = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/password/',
      headers: auth,
      payload: { new_password: 'another good one' },
    });
    expect(json(noCurrent).code).toBe('password_required');
    const missing = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/password/',
      headers: auth,
      payload: {},
    });
    expect(json(missing)).toEqual({ new_password: ['This field is required.'] });
    const changed = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/password/',
      headers: auth,
      payload: { current_password: 'correct horse', new_password: 'another good one' },
    });
    expect(json(changed)).toEqual({ password_protected: true, recovery_code: null });
    const code = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/recovery-code/',
      headers: auth,
      payload: { current_password: 'another good one' },
    });
    expect(Object.keys(json(code))).toEqual(['recovery_code']);
    const settings = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/settings/',
      headers: auth,
      payload: { current_password: 'another good one', idle_minutes: 30 },
    });
    expect(json(settings)).toEqual({ password_protected: true, idle_minutes: 30 });
    const range = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/settings/',
      headers: auth,
      payload: { idle_minutes: 0 },
    });
    expect(json(range)).toEqual({
      idle_minutes: ['Ensure this value is greater than or equal to 1.'],
    });
    const high = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/settings/',
      headers: auth,
      payload: { idle_minutes: 241 },
    });
    expect(json(high)).toEqual({
      idle_minutes: ['Ensure this value is less than or equal to 240.'],
    });
    const float = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/settings/',
      headers: auth,
      payload: { idle_minutes: 'x' },
    });
    expect(json(float)).toEqual({ idle_minutes: ['A valid integer is required.'] });
  });
});

describe('the user', () => {
  it('answers the user and its memberships, and patches the editable fields', async () => {
    const api = await makeApp();
    const { auth } = await signIn(api);
    const me = json(await call(api.app, { method: 'GET', url: '/api/v1/user/me/', headers: auth }));
    expect(Object.keys(me)).toEqual([
      'id',
      'username',
      'email',
      'first_name',
      'last_name',
      'date_joined',
      'memberships',
    ]);
    expect(me.memberships[0]).toMatchObject({
      role: 'owner',
      organization: { id: 1, name: 'My library' },
    });
    expect(me.date_joined).toBe('2026-12-09T12:00:00Z');
    const patched = await call(api.app, {
      method: 'PATCH',
      url: '/api/v1/user/me/',
      headers: auth,
      payload: { first_name: 'Ada', username: 'hacker' },
    });
    expect(json(patched)).toMatchObject({ first_name: 'Ada', username: me.username });
    const bad = await call(api.app, {
      method: 'PATCH',
      url: '/api/v1/user/me/',
      headers: auth,
      payload: { first_name: 'x'.repeat(151) },
    });
    expect(json(bad)).toEqual({
      first_name: ['Ensure this field has no more than 150 characters.'],
    });
  });
});

describe('the organization guard', () => {
  it('resolves X-Organization-Id for a member only, and runs after the session', async () => {
    const api = await makeApp({ routes: [probes] });
    const none = await call(api.app, { method: 'GET', url: '/mine/' });
    expect(none.statusCode).toBe(401);
    const { auth } = await signIn(api);
    for (const org of [undefined, '', '99', 'x']) {
      const response = await call(api.app, {
        method: 'GET',
        url: '/mine/',
        headers: { ...auth, ...(org === undefined ? {} : { 'x-organization-id': org }) },
      });
      expect(response.statusCode).toBe(403);
      expect(json(response)).toEqual({ detail: 'You must be a member of this organization.' });
    }
    const ok = await call(api.app, {
      method: 'GET',
      url: '/mine/',
      headers: { ...auth, 'x-organization-id': '1' },
    });
    expect(json(ok)).toEqual({
      org: { id: 1, name: 'My library', slug: 'my-library', role: 'owner' },
      user: 1,
    });
  });

  it('never trusts an organization an earlier request set', async () => {
    const api = await makeApp({ routes: [probes] });
    const { auth } = await signIn(api);
    await call(api.app, {
      method: 'GET',
      url: '/mine/',
      headers: { ...auth, 'x-organization-id': '1' },
    });
    const second = await call(api.app, { method: 'GET', url: '/mine/', headers: auth });
    expect(second.statusCode).toBe(403);
  });
});

describe('the factory', () => {
  it('can be built twice from one set of dependencies', async () => {
    const api = await makeApp();
    const again = await createApp({ deps: api.deps, launch: api.launch });
    expect((await call(again, { method: 'GET', url: '/health/live/' })).statusCode).toBe(200);
    expect(HOST).toBeTruthy();
  });
});
