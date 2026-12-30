// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The development engine's account reset route: only that engine is given it (`sidecar/src/dev/main.ts`), behind the gate.
import { describe, expect, it } from 'vitest';
import { devRoutes } from '../src/index.js';
import { call, json, makeApp, signIn } from './helpers.js';

const URL = '/dev-test/reset-local-account/';

describe('POST /dev-test/reset-local-account/', () => {
  it.each(['desktop', 'development'] as const)(
    'is not in an app nobody gave it to (404), %s or not',
    async (env) => {
      const api = await makeApp({ env });
      await signIn(api);
      const response = await call(api.app, { method: 'POST', url: URL });
      expect(response.statusCode).toBe(404);
      // and the account is still there
      const status = await call(api.app, { method: 'GET', url: '/api/v1/local/status/' });
      expect(json(status).exists).toBe(true);
    },
  );

  it('is behind the launch gate in a development process', async () => {
    const api = await makeApp({ env: 'development', routes: [devRoutes] });
    const response = await call(api.app, { method: 'POST', url: URL, token: null });
    expect(response.statusCode).toBe(403);
    expect(json(response).code).toBe('launch_refused');
  });

  it('removes the account, its sessions and its user, and the next setup makes a new account', async () => {
    const api = await makeApp({ env: 'development', routes: [devRoutes] });
    const { auth } = await signIn(api);
    const before = await call(api.app, {
      method: 'GET',
      url: '/api/v1/user/me/',
      headers: auth,
    });
    expect(before.statusCode).toBe(200);

    const reset = await call(api.app, { method: 'POST', url: URL });
    expect([reset.statusCode, json(reset)]).toEqual([200, { removed: true }]);

    // the session is gone, the profile has no account, the old user can no longer sign in
    const after = await call(api.app, {
      method: 'GET',
      url: '/api/v1/user/me/',
      headers: auth,
    });
    expect(after.statusCode).toBe(401);
    expect(json(await call(api.app, { method: 'GET', url: '/api/v1/local/status/' })).exists).toBe(
      false,
    );
    const users = await api.db.selectFrom('auth_user').select(['is_active', 'password']).execute();
    expect(users).toHaveLength(1);
    expect(users[0]!.is_active).toBe(0);
    expect(users[0]!.password.startsWith('!')).toBe(true); // the unusable password

    const again = await signIn(api);
    expect(again.auth.authorization).not.toBe(auth.authorization);
    const second = await call(api.app, { method: 'POST', url: URL });
    expect(json(second)).toEqual({ removed: true });
  });

  it('says so when there is no account', async () => {
    const api = await makeApp({ env: 'development', routes: [devRoutes] });
    const response = await call(api.app, { method: 'POST', url: URL });
    expect([response.statusCode, json(response)]).toEqual([200, { removed: false }]);
  });
});
