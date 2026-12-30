// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// POST /jobs/: a PENDING job with its
// options frozen in `options_snapshot`, then `processing.process_batch` queued with the job's and the organization's
// ids. The rules are `options.ts`'.
import type { FastifyInstance } from 'fastify';
import { toDbDate } from '@imageprep/db';
import { requireOrg, requireSession } from '@imageprep/http';
import { newId, uuidOut } from '@imageprep/library-api';
import type { JobsApiContext } from '../context.js';
import { jobJson, jobNames } from '../job-json.js';

export const PROCESS_BATCH_TASK = 'processing.process_batch';

export function registerJobCreate(app: FastifyInstance, ctx: JobsApiContext): void {
  const { db } = ctx.deps;
  const guards = [requireSession(ctx.deps), requireOrg(ctx.deps)];

  app.post('/api/v1/jobs/', { preHandler: guards }, async (request, reply) => {
    const org = request.org!;
    const create = await ctx.rules.validateJobCreate(db, org, request.body);
    const id = newId();
    await db
      .insertInto('processing_processingjob')
      .values({
        id,
        name: '',
        options_snapshot: JSON.stringify(create.snapshot),
        status: 'pending',
        total_images: 0,
        completed_images: 0,
        failed_images: 0,
        error_summary: '[]',
        started_at: null,
        completed_at: null,
        created_at: toDbDate(ctx.deps.clock.now()),
        batch_id: create.batchId,
        created_by_id: request.principal!.userId,
        organization_id: org.id,
        preset_id: create.presetId,
      })
      .execute();
    // Queued after the row is saved, outside a transaction: the task takes the job's and the organization's ids.
    await ctx.jobs.enqueue(PROCESS_BATCH_TASK, [uuidOut(id), String(org.id)]);
    ctx.deps.log(
      `Processing job ${uuidOut(id)} created by user ${request.principal!.userId} (org ${org.id})`,
    );
    const row = await db
      .selectFrom('processing_processingjob')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    reply.code(201);
    return jobJson(row, await jobNames(db, [row]));
  });
}
