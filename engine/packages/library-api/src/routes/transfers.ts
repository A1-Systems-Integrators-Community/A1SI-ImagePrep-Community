// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// How far a running import or export has got, and Cancel. The shell's main process asks for the page, which
// never calls these itself (`requireMain()`).
// The main token is the only guard, with no session and no organization: a lock or an expired session must not leave
// work running that nobody can stop. They read no library data, answer counts and a flag (never a path or a name), and
// reach only the operation whose id the caller made up when it started it.
import type { FastifyInstance } from 'fastify';
import { requireMain } from '@imageprep/http';
import { HttpError } from '@imageprep/contract';
import { pathUuid, uuidOut, type LibraryContext } from '../format.js';

const notFound = () => new HttpError(404, null, 'Not found.');

function transferId(raw: string): string {
  const hex = pathUuid(raw);
  if (hex === null) throw notFound();
  return uuidOut(hex);
}

export function registerTransfers(app: FastifyInstance, ctx: LibraryContext): void {
  const guards = [requireMain()];

  app.get<{ Params: { id: string } }>(
    '/api/v1/library/transfers/:id/',
    { preHandler: guards },
    async (request) => {
      const status = ctx.transfers.status(transferId(request.params.id));
      if (!status) throw notFound();
      return status;
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/library/transfers/:id/cancel/',
    { preHandler: guards },
    async (request, reply) => {
      ctx.transfers.cancel(transferId(request.params.id));
      return reply.code(204).send();
    },
  );

  // A closing engine stops what runs and waits for it to clean up (`compose.ts` asks first, on its own).
  app.addHook('preClose', async () => ctx.transfers.stop());
}
