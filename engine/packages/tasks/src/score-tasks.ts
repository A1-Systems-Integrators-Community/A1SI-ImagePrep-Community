// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `images.score_image` and `images.score_batch` registered with the queue. The score is computed
// in a `pipeline` worker (`worker-calls.ts`), so the stored file is decoded by a child that can be killed; the rows
// are loaded and written here, every one within the task's organization.
import { toDbDate, type Db } from '@imageprep/db';
import type { JobsApi } from '@imageprep/contract';
import { bodyUuid, DEFAULT_LIMITS, kindOf, uuidOut, type FileKind } from '@imageprep/library-api';
import {
  scoreBatch,
  scoreImage,
  SCORE_BATCH_TASK,
  SCORE_IMAGE_TASK,
  type BatchScoreDeps,
  type ScoreStore,
} from '@imageprep/scoring';
import type { LibraryFiles } from '@imageprep/storage';
import { scoreInWorker } from './worker-calls.js';

/** Retried on I/O errors: a Node system error carries an errno `code`. */
const isIoError = (error: unknown): boolean =>
  typeof (error as { code?: unknown } | null)?.code === 'string' &&
  /^E[A-Z0-9]+$/.test((error as { code: string }).code);

/** The id of a task argument as the database holds it (the API form is hyphenated), or null. */
const idOf = (value: unknown): string | null => bodyUuid(value);

const orgOf = (value: unknown): number | null => {
  const n = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

export function scoreStore(
  db: Db,
  files: LibraryFiles,
  kinds: readonly FileKind[] = [],
): ScoreStore {
  return {
    async findImage(imageId, organizationId) {
      const id = idOf(imageId);
      const org = orgOf(organizationId);
      if (id === null || org === null) return null;
      const row = await db
        .selectFrom('images_image')
        .select(['file'])
        .where('id', '=', id)
        .where('organization_id', '=', org)
        .where('is_deleted', '=', 0)
        .executeTakeFirst();
      return row ? { key: row.file, notScored: kindOf(kinds, row.file)?.notScored } : null;
    },
    readFile: (key) => files.read(key, DEFAULT_LIMITS.maxFileSize),
    async saveScore(imageId, organizationId, result) {
      await db
        .updateTable('images_image')
        .set({
          ai_detection_score: result.score,
          ai_detection_engine: result.engine,
          ai_score_updated_at: toDbDate(result.updatedAt),
          ai_score_details: JSON.stringify(result.details),
        })
        .where('id', '=', idOf(imageId) ?? '')
        .where('organization_id', '=', orgOf(organizationId) ?? -1)
        .execute();
    },
  };
}

export function batchScoreDeps(db: Db, jobs: JobsApi): BatchScoreDeps {
  return {
    async imageIds(batchId, organizationId) {
      const id = idOf(batchId);
      const org = orgOf(organizationId);
      if (id === null || org === null) return null;
      const batch = await db
        .selectFrom('batches_batch')
        .select(['id', 'organization_id'])
        .where('id', '=', id)
        .where('organization_id', '=', org)
        .executeTakeFirst();
      if (!batch) return null;
      const rows = await db
        .selectFrom('batches_batchimage as bi')
        .innerJoin('images_image as i', 'i.id', 'bi.image_id')
        .select('i.id')
        .where('bi.batch_id', '=', batch.id)
        .where('i.organization_id', '=', batch.organization_id)
        .where('i.is_deleted', '=', 0)
        .execute();
      return rows.map((r) => uuidOut(r.id));
    },
    enqueue: (imageId, organizationId) =>
      jobs.enqueue(SCORE_IMAGE_TASK.name, [imageId, organizationId]),
  };
}

/** Registers the two scoring tasks. `score_image` runs the scorer in a worker of the `pipeline` kind. */
export function registerScoringTasks(
  jobs: JobsApi,
  deps: { db: Db; files: LibraryFiles; kinds?: readonly FileKind[] },
): void {
  const store = scoreStore(deps.db, deps.files, deps.kinds);
  jobs.defineTask<[string, string], unknown>(
    { ...SCORE_IMAGE_TASK, maxRetries: 3, retryDelaySeconds: 10, retryOn: isIoError },
    ([imageId, organizationId], ctx) =>
      scoreImage(
        { store, compute: (bytes) => scoreInWorker(ctx.runIn, bytes) },
        { imageId, organizationId },
        ctx,
      ),
  );
  const batch = batchScoreDeps(deps.db, jobs);
  jobs.defineTask<[string, string], unknown>(SCORE_BATCH_TASK, ([batchId, organizationId], ctx) =>
    scoreBatch(batch, { batchId, organizationId }, ctx),
  );
}
