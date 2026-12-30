// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Nothing secret is logged or echoed by the account endpoints: no password,
// recovery code or session token in a log line or an error body.
import { describe, expect, it } from 'vitest';
import { call, json, makeApp } from './helpers.js';

describe('the local account and its secrets', () => {
  it('logs and echoes no password, recovery code or token', async () => {
    const api = await makeApp();
    const password = 'unique horse staple 9917';
    const newPassword = 'another unique passphrase 4471';
    const post = (url: string, payload: object, headers: Record<string, string> = {}) =>
      call(api.app, { method: 'POST', url, payload, headers });
    const setup = await post('/api/v1/local/setup/', { password_protected: true, password });
    const { session, recovery_code: code } = json(setup);
    const auth = { authorization: `Bearer ${session.token}` };
    const bodies = [
      (await post('/api/v1/local/unlock/', { password: 'wrong wrong wrong' })).body,
      (await post('/api/v1/local/unlock/', { password: '' })).body,
      (
        await post('/api/v1/local/recover/', {
          recovery_code: 'WRONG-WRONG',
          new_password: newPassword,
        })
      ).body,
      (
        await post(
          '/api/v1/local/password/',
          { current_password: 'bad', new_password: newPassword },
          auth,
        )
      ).body,
      (
        await post(
          '/api/v1/local/password/',
          { current_password: password, new_password: '1234' },
          auth,
        )
      ).body,
    ];
    const recovered = await post('/api/v1/local/recover/', {
      recovery_code: code,
      new_password: newPassword,
    });
    expect(recovered.statusCode).toBe(200);
    const everything = [...bodies, ...api.lines].join('\n');
    for (const secret of [password, newPassword, code, session.token, 'wrong wrong wrong']) {
      expect(everything).not.toContain(secret);
    }
  });
});
