// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The coercions and messages of the fields the account routes take, the gate's 403 without CORS headers,
// and that no secret shows in anything a log or an error report might print.
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { concealed, routes } from '@imageprep/contract';
import { ORIGIN, call, json, makeApp, signIn } from './helpers.js';

describe('the gate answers without CORS headers', () => {
  it('sends none on its 403, whatever the origin', async () => {
    const { app } = await makeApp();
    for (const headers of [
      { origin: ORIGIN },
      { origin: 'https://evil.example' },
      { host: 'evil.example', origin: ORIGIN },
    ]) {
      const response = await call(app, { method: 'GET', url: '/health/', token: null, headers });
      expect(response.statusCode).toBe(403);
      expect(
        Object.keys(response.headers).filter(
          (h) => h.startsWith('access-control-') || h === 'vary',
        ),
      ).toEqual([]);
    }
    const ok = await call(app, { method: 'GET', url: '/health/', headers: { origin: ORIGIN } });
    expect(ok.headers['access-control-allow-origin']).toBe(ORIGIN);
  });
});

describe('CharField', () => {
  it('trims the name before the length check, and stores it trimmed', async () => {
    const api = await makeApp();
    const padded = `  ${'a'.repeat(100)}  `;
    const response = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/setup/',
      payload: { password_protected: false, name: padded },
    });
    expect(response.statusCode).toBe(201);
    const row = await api.db
      .selectFrom('accounts_organization')
      .select('name')
      .executeTakeFirstOrThrow();
    expect(row.name).toBe('a'.repeat(100));
  });

  it('counts code points, strips whitespace and refuses a NUL', async () => {
    const api = await makeApp();
    const post = (name: string) =>
      call(api.app, {
        method: 'POST',
        url: '/api/v1/local/setup/',
        payload: { password_protected: false, name },
      });
    // 100 emoji are 200 UTF-16 units but 100 characters: accepted. 101 are not.
    const tooLong = await post('\u{1F642}'.repeat(101));
    expect(tooLong.statusCode).toBe(400);
    expect(json(tooLong)).toEqual({ name: ['Ensure this field has no more than 100 characters.'] });
    const nul = await post('a\u0000b');
    expect(json(nul)).toEqual({ name: ['Null characters are not allowed.'] });
    const ok = await post('\u{1F642}'.repeat(100));
    expect(ok.statusCode).toBe(201);
    const row = await api.db
      .selectFrom('accounts_organization')
      .select('name')
      .executeTakeFirstOrThrow();
    expect([...row.name]).toHaveLength(100);
  });

  it('strips U+001C to U+001F and keeps U+FEFF', async () => {
    const api = await makeApp();
    const response = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/setup/',
      payload: { password_protected: false, name: '\u001f\ufeffStudio\u001c' },
    });
    expect(response.statusCode).toBe(201);
    const row = await api.db
      .selectFrom('accounts_organization')
      .select('name')
      .executeTakeFirstOrThrow();
    expect(row.name).toBe('\ufeffStudio');
  });

  it('trims the profile names and takes numbers as text, but not booleans', async () => {
    const api = await makeApp();
    const { auth } = await signIn(api);
    const patched = await call(api.app, {
      method: 'PATCH',
      url: '/api/v1/user/me/',
      headers: auth,
      payload: { first_name: ' Ada ', last_name: 42 },
    });
    expect(json(patched)).toMatchObject({ first_name: 'Ada', last_name: '42' });
    const bad = await call(api.app, {
      method: 'PATCH',
      url: '/api/v1/user/me/',
      headers: auth,
      payload: { first_name: true },
    });
    expect(json(bad)).toEqual({ first_name: ['Not a valid string.'] });
    const blank = await call(api.app, {
      method: 'PATCH',
      url: '/api/v1/user/me/',
      headers: auth,
      payload: { first_name: '   ' },
    });
    expect(json(blank).first_name).toBe('');
  });

  it('keeps the whitespace of a password and refuses an empty required one', async () => {
    const api = await makeApp();
    const response = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/recover/',
      payload: { recovery_code: '', new_password: '   ' },
    });
    expect(json(response)).toEqual({ recovery_code: ['This field may not be blank.'] });
  });
});

describe('BooleanField and IntegerField', () => {
  it.each([
    ['true', true],
    ['True', true],
    ['ON', true],
    ['1', true],
    [1, true],
    ['no', false],
    ['False', false],
    [0, false],
  ])('read %j as a boolean', (value, expected) => {
    expect(routes.SetupRequest.parse({ password_protected: value }).password_protected).toBe(
      expected,
    );
  });

  it.each(['maybe', '', 2, 1.5, [], {}])('refuse %j as a boolean', (value) => {
    expect(routes.SetupRequest.safeParse({ password_protected: value }).success).toBe(false);
  });

  it.each([
    [15, 15],
    ['15', 15],
    ['15.0', 15],
    [' 30 ', 30],
    ['+5', 5],
    ['1_0', 10],
    [20.0, 20],
  ])('read %j as an integer', (value, expected) => {
    expect(routes.SettingsRequest.parse({ idle_minutes: value }).idle_minutes).toBe(expected);
  });

  it.each(['x', '1.5', 1.5, true, null, [], '', '1e2'])('refuse %j as an integer', (value) => {
    expect(routes.SettingsRequest.safeParse({ idle_minutes: value }).success).toBe(false);
  });

  it('answer through the routes with the field messages', async () => {
    const api = await makeApp();
    const { auth } = await signIn(api);
    const send = (payload: unknown) =>
      call(api.app, {
        method: 'POST',
        url: '/api/v1/local/settings/',
        headers: auth,
        payload: payload as never,
      });
    expect(json(await send({ idle_minutes: '20' }))).toEqual({
      password_protected: false,
      idle_minutes: 20,
    });
    expect(json(await send({ idle_minutes: true }))).toEqual({
      idle_minutes: ['A valid integer is required.'],
    });
    expect(json(await send({ idle_minutes: null }))).toEqual({
      idle_minutes: ['This field may not be null.'],
    });
    expect(json(await send({}))).toEqual({ idle_minutes: ['This field is required.'] });
    const setup = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/setup/',
      payload: { password_protected: 'maybe' },
    });
    expect(json(setup)).toEqual({ password_protected: ['Must be a valid boolean.'] });
  });
});

describe('bodies', () => {
  it('answers a JSON null with the null message', async () => {
    const api = await makeApp();
    const response = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/setup/',
      headers: { 'content-type': 'application/json' },
      payload: 'null',
    });
    expect(json(response)).toEqual({ non_field_errors: ['This field may not be null.'] });
  });

  it('ignores the Content-Type on a route that reads no body, and refuses it on one that does', async () => {
    const api = await makeApp();
    const { auth } = await signIn(api);
    for (const url of ['/api/v1/local/activity/', '/api/v1/local/lock/']) {
      const response = await call(api.app, {
        method: 'POST',
        url,
        headers: { ...auth, 'content-type': 'text/plain' },
        payload: 'x=1',
      });
      expect(response.statusCode, url).toBe(204);
      if (url.endsWith('activity/')) continue;
    }
    const unlock = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/unlock/',
      headers: { 'content-type': 'text/plain' },
      payload: 'x',
    });
    expect(unlock.statusCode).toBe(415);
    expect(json(unlock)).toEqual({ detail: 'Unsupported media type "text/plain" in request.' });
    const empty = await call(api.app, {
      method: 'POST',
      url: '/api/v1/local/unlock/',
      headers: { 'content-type': 'text/plain' },
    });
    expect(empty.statusCode).toBe(200); // no body is no body: an unprotected account unlocks, not a 415
  });
});

describe('secrets', () => {
  const SECRET = 'S3CRET-VALUE-S3CRET-VALUE-S3CRET-VALUE';

  it('are not enumerable: JSON and inspect of the config and of the deps carry none', async () => {
    const api = await makeApp();
    const config = api.deps.config;
    expect(config.secrets.secretKey).toBe('k'.repeat(40));
    for (const value of [config, api.deps]) {
      for (const text of [
        JSON.stringify(value),
        inspect(value, { depth: 6 }),
        inspect(value, { depth: 6, getters: true }),
      ]) {
        expect(text).not.toContain('k'.repeat(40));
        expect(text).not.toContain('p'.repeat(40));
      }
    }
    expect({ ...config }).not.toHaveProperty('secrets');
  });

  it('are hidden by concealed() field by field', () => {
    const hidden = concealed({ a: SECRET, b: SECRET });
    expect(hidden.a).toBe(SECRET);
    expect(JSON.stringify(hidden)).toBe('{}');
    expect(inspect(hidden)).not.toContain(SECRET);
    expect(Object.keys(hidden)).toEqual([]);
  });
});

describe('the app logger', () => {
  it('stays off: a request with ?sig= is not serialised anywhere', async () => {
    const api = await makeApp();
    const lines: string[] = [];
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = ((chunk: unknown) => (
      lines.push(String(chunk)),
      true
    )) as typeof process.stdout.write;
    try {
      await call(api.app, { method: 'GET', url: '/api/v1/images/x/file/?sig=SECRETSIG' });
      await call(api.app, {
        method: 'GET',
        url: '/api/v1/images/x/file/?sig=SECRETSIG',
        token: null,
      });
    } finally {
      process.stdout.write = write;
    }
    expect(lines.join('')).not.toContain('SECRETSIG');
    expect(api.lines.join('\n')).not.toContain('SECRETSIG');
  });
});
