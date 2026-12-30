// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `/health/` (the database only; 503 names the dependency, not the error) and `/health/live/`: outside the version,
// no credentials, and still behind the launch gate.
import { sql } from 'kysely';
import type { RouteModule } from '../deps.js';

export const healthRoutes: RouteModule = (app, deps) => {
  const gitSha = deps.config.gitSha || 'unknown';

  app.get('/health/live/', async () => ({ status: 'ok', git_sha: gitSha }));

  app.get('/health/', async (_request, reply) => {
    try {
      await sql`select 1`.execute(deps.db);
    } catch (error) {
      // The class only: the message can name paths.
      deps.log(
        `Health check: database unreachable: ${error instanceof Error ? error.name : 'unknown'}`,
      );
      return reply
        .code(503)
        .send({ status: 'degraded', errors: { database: 'unreachable' }, git_sha: gitSha });
    }
    return { status: 'ok', git_sha: gitSha };
  });
};
