// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Route guards, as `preHandler`s: the session, the active organization and the shell's main process.
import type { FastifyRequest } from 'fastify';
import type { Deps } from './deps.js';
import { mainTokenOk } from './launch.js';
import { notAuthenticated, permissionDenied } from './errors.js';

type Guard = (request: FastifyRequest) => Promise<void>;

/** A live Bearer session. A token that does not work is a 401 `session_expired`; no token, a 401
 *  without a code. Never moves `last_activity`: only `POST /local/activity/` does. */
export function requireSession(deps: Pick<Deps, 'auth'>): Guard {
  return async (request) => {
    const principal = await deps.auth.authenticate(request.headers.authorization);
    if (principal === null) throw notAuthenticated();
    request.principal = principal;
  };
}

/** A member of the organization, and the only place `X-Organization-Id` is resolved: it re-checks the membership on
 *  every request. Anything `request.org` held before is ignored, never trusted. Runs after `requireSession`. */
export function requireOrg(deps: Pick<Deps, 'auth'>): Guard {
  return async (request) => {
    request.org = null;
    if (request.principal === null) throw notAuthenticated();
    const header = request.headers['x-organization-id'];
    const org = await deps.auth.resolveOrg(
      request.principal.userId,
      Array.isArray(header) ? header[0] : header,
    );
    if (org === null) throw permissionDenied('You must be a member of this organization.');
    request.org = org;
  };
}

/** IsMainProcess: only the shell's main process passes (`X-ImagePrep-Main-Token`); for the routes that read or write
 *  paths on the user's disk. The renderer holds only the launch token. */
export function requireMain(): Guard {
  return async (request) => {
    if (!mainTokenOk(request.server.launch, request)) {
      throw permissionDenied("This route is for the app's main process only.");
    }
  };
}
