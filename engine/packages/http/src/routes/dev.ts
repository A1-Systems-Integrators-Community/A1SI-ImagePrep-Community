// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Routes of the development test launcher only (`--dev-test-port`, `env: 'development'`): what the Playwright suite
// needs and the API offers nowhere else. Only the development engine is given this module (`sidecar/src/dev/`); the
// one that ships does not hold it and answers 404. They sit behind the launch gate like every route.
import type { RouteModule } from '../deps.js';

export const devRoutes: RouteModule = (app, deps) => {
  /** Resets the local account: the next `POST /api/v1/local/setup/` makes a new one. */
  app.post('/dev-test/reset-local-account/', async () => {
    const removed = await deps.auth.resetLocalAccount();
    deps.log(`dev-test: local account ${removed ? 'removed' : 'absent'}`);
    return { removed };
  });
};
