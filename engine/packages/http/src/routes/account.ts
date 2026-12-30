// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `/api/v1/local/*` and `user/me/`.
// The local endpoints are JSON only and `Cache-Control: no-store`; `status`, `setup`, `unlock` and `recover` take no
// session and ignore any `Authorization` header; the rest need a live one.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ZodType } from 'zod';
import { routes } from '@imageprep/contract';
import type { Principal } from '@imageprep/auth';
import type { Deps, RouteModule } from '../deps.js';
import { fieldErrors, jsonBody } from '../errors.js';
import { requireSession } from '../guards.js';

/** The validated data, or the field-error body. */
export function parse<T>(schema: ZodType<T>, body: unknown): T {
  const input = jsonBody(body);
  const result = schema.safeParse(input);
  if (!result.success) throw fieldErrors(result.error, input);
  return result.data;
}

const noContent = (reply: FastifyReply) => reply.code(204).send();

export const accountRoutes: RouteModule = (app, deps) => {
  const { auth } = deps;
  const session = requireSession(deps);
  const principal = (request: FastifyRequest): Principal => request.principal!;

  // ---- /api/v1/local/ ---------------------------------------------------------------------------------------
  app.register(
    async (local: FastifyInstance) => {
      local.addHook('onSend', async (_request, reply) => {
        reply.header('Cache-Control', 'no-store');
      });

      local.get('/status/', async () => auth.status());

      local.post('/setup/', async (request, reply) => {
        const data = parse(routes.SetupRequest, request.body);
        const out = await auth.setup({
          passwordProtected: data.password_protected,
          password: data.password,
          name: data.name,
        });
        return reply.code(201).send(out);
      });

      local.post('/unlock/', async (request) => {
        const data = parse(routes.UnlockRequest, request.body);
        return auth.unlock(data.password);
      });

      local.post('/recover/', async (request) => {
        const data = parse(routes.RecoverRequest, request.body);
        return auth.recover(data.recovery_code, data.new_password);
      });

      local.post('/lock/', { preHandler: session }, async (request, reply) => {
        await auth.lock(principal(request));
        return noContent(reply);
      });

      local.post('/activity/', { preHandler: session }, async (request, reply) => {
        await auth.activity(principal(request));
        return noContent(reply);
      });

      local.post('/password/', { preHandler: session }, async (request) => {
        const data = parse(routes.PasswordRequest, request.body);
        return auth.changePassword(principal(request), {
          currentPassword: data.current_password,
          newPassword: data.new_password,
        });
      });

      local.post('/recovery-code/', { preHandler: session }, async (request) => {
        const data = parse(routes.CurrentPasswordRequest, request.body);
        return auth.replaceRecoveryCode(principal(request), data.current_password);
      });

      local.get('/settings/', { preHandler: session }, async (request) =>
        auth.settings(principal(request)),
      );

      local.post('/settings/', { preHandler: session }, async (request) => {
        const data = parse(routes.SettingsRequest, request.body);
        return auth.setSettings(principal(request), {
          currentPassword: data.current_password,
          idleMinutes: data.idle_minutes,
        });
      });
    },
    { prefix: '/api/v1/local' },
  );

  // ---- the user ---------------------------------------------------------------------------------------------
  app.get('/api/v1/user/me/', { preHandler: session }, async (request) =>
    auth.profile(principal(request).userId),
  );

  app.patch('/api/v1/user/me/', { preHandler: session }, async (request) => {
    const data = parse(routes.UserProfilePatch, request.body);
    return auth.patchProfile(principal(request).userId, data);
  });
};

export type { Deps };
