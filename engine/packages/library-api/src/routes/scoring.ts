// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Scoring routes: `POST /images/{id}/score/` (synchronous, bounded) and `POST /batches/{id}/score/` (queues the
// batch task). The scorer itself is the `scoring` package's, passed in as `ScoringPort`.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '@imageprep/contract';
import { requireOrg, requireSession } from '@imageprep/http';
import { StorageError } from '@imageprep/storage';
import { nowDb, pathUuid, uuidOut, type LibraryContext } from '../format.js';
import { kindOf } from '../kinds.js';
import { ImageSafetyError } from '../safety.js';
import { toApiDate } from '@imageprep/db';

export interface ScoringPort {
  engineName: string;
  /** Scores the stored bytes. */
  score(data: Buffer): Promise<{ score: number; tests: unknown[] }>;
}

const MAX_SYNC_FILE_SIZE = 25 * 1024 * 1024;

export function registerScoring(
  app: FastifyInstance,
  ctx: LibraryContext,
  scoring: ScoringPort | undefined,
): void {
  const { db } = ctx.deps;
  const guards = [requireSession(ctx.deps), requireOrg(ctx.deps)];

  app.post<{ Params: { id: string } }>(
    '/api/v1/images/:id/score/',
    { preHandler: guards },
    async (request) => {
      const id = pathUuid(request.params.id);
      const orgId = request.org!.id;
      const image =
        id === null
          ? undefined
          : await db
              .selectFrom('images_image')
              .selectAll()
              .where('id', '=', id)
              .where('organization_id', '=', orgId)
              .where('is_deleted', '=', 0)
              .executeTakeFirst();
      if (!image) throw new HttpError(404, null, 'Image not found.');
      if (!image.file) throw new HttpError(400, null, 'Image has no file.');
      const kind = kindOf(ctx.kinds, image.file);
      if (kind) throw new HttpError(400, null, kind.notScored);
      if (image.file_size && image.file_size > MAX_SYNC_FILE_SIZE) {
        throw new HttpError(
          413,
          null,
          'Image too large for interactive scoring. Use batch scoring instead.',
        );
      }
      let data: Buffer;
      let size: { width: number; height: number };
      try {
        data = await ctx.files.read(image.file, ctx.limits.maxFileSize);
        size = await ctx.probe.headerSize(data, ctx.limits);
      } catch (error) {
        if (error instanceof ImageSafetyError) {
          const status =
            error.code === 'parse_budget' ? 400 : error.code === 'insufficient_space' ? 507 : 413;
          throw new HttpError(status, error.code, error.detail);
        }
        if (error instanceof StorageError && error.code === 'too_large') {
          throw new HttpError(
            413,
            'file_too_large',
            'The file is larger than the maximum allowed size.',
          );
        }
        throw new HttpError(500, null, 'Scoring failed.');
      }
      const max = ctx.limits.syncScoreMaxPixels;
      if (size.width * size.height > max) {
        throw new HttpError(
          413,
          null,
          `Image too large for interactive scoring (${size.width}x${size.height}, more than ${max.toLocaleString('en-US')} pixels). Use batch scoring instead: POST /api/v1/batches/{batch_id}/score/ scores it in a worker.`,
        );
      }
      // no scorer passed (the sidecar passes one; a test may not): the same answer as for a scorer that fails (no code outside the error table)
      if (!scoring) throw new HttpError(500, null, 'Scoring failed.');
      let result: { score: number; tests: unknown[] };
      try {
        result = await scoring.score(data);
      } catch {
        ctx.deps.log(`Scoring failed for image ${uuidOut(image.id)}`);
        throw new HttpError(500, null, 'Scoring failed.');
      }
      const now = nowDb(ctx);
      await db
        .updateTable('images_image')
        .set({
          ai_detection_score: result.score,
          ai_detection_engine: scoring.engineName,
          ai_score_updated_at: now,
          ai_score_details: JSON.stringify(result.tests),
        })
        .where('id', '=', image.id)
        .where('organization_id', '=', orgId)
        .execute();
      return {
        score: result.score,
        engine: scoring.engineName,
        updated_at: `${toApiDate(now).replace('Z', '')}+00:00`,
        tests: result.tests,
      };
    },
  );

  app.post<{ Params: { batchId: string } }>(
    '/api/v1/batches/:batchId/score/',
    { preHandler: guards },
    async (request: FastifyRequest<{ Params: { batchId: string } }>, reply) => {
      const id = pathUuid(request.params.batchId);
      const batch =
        id === null
          ? undefined
          : await db
              .selectFrom('batches_batch')
              .select('id')
              .where('id', '=', id)
              .where('organization_id', '=', request.org!.id)
              .executeTakeFirst();
      if (!batch) throw new HttpError(404, null, 'Batch not found.');
      await ctx.enqueue('images.score_batch', [uuidOut(batch.id), String(request.org!.id)]);
      return reply
        .code(202)
        .send({ detail: 'Batch scoring task dispatched.', batch_id: uuidOut(batch.id) });
    },
  );
}
