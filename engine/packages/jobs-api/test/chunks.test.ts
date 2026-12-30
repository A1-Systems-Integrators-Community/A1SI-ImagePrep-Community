// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Lists that come from a request or grow with the data go to SQLite in chunks: one statement binds at most 32,766
// parameters on current builds and 999 on older ones, and the Linux runner's build refused a 2,500-row group insert.
// The test counts the parameters of every statement a request prepares, so it does not depend on the limit of the
// SQLite this machine has.
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  chunked,
  eachChunk,
  inChunks,
  MAX_PARAMS,
  rowsPerInsert,
  SQL_CHUNK,
} from '../src/chunks.js';
import { dbTime, hex, makeJobsApp, dashed, type TestApi } from './helpers.js';
import { limit } from '../../../test/machine.mjs';

describe('the chunk helpers', () => {
  it('cut a list into pieces of at most SQL_CHUNK and keep its order', () => {
    const items = Array.from({ length: 1001 }, (_, i) => i);
    const pieces = chunked(items);
    expect(pieces.map((p) => p.length)).toEqual([400, 400, 201]);
    expect(pieces.flat()).toEqual(items);
    expect(chunked([])).toEqual([]);
    expect(SQL_CHUNK).toBeLessThan(999);
    expect([rowsPerInsert(4), rowsPerInsert(20), rowsPerInsert(2000)]).toEqual([225, 45, 1]);
    expect(rowsPerInsert(4) * 4).toBeLessThanOrEqual(MAX_PARAMS);
  });

  it('inChunks joins what each chunk returns, eachChunk sums what each returns', async () => {
    const seen: number[] = [];
    const rows = await inChunks(
      [1, 2, 3, 4, 5],
      async (c) => (seen.push(c.length), c.map((n) => n * 2)),
      2,
    );
    expect([rows, seen]).toEqual([
      [2, 4, 6, 8, 10],
      [2, 2, 1],
    ]);
    expect(await eachChunk([1, 2, 3, 4, 5], async (c) => c.length, 2)).toBe(5);
    expect(await eachChunk([1, 2, 3], async () => undefined, 2)).toBe(0);
    expect(await inChunks([], async () => [1])).toEqual([]);
  });
});

describe('a request with a long list never prepares a statement with a long parameter list', () => {
  let api: TestApi;
  let most = 0;
  const original = DatabaseSync.prototype.prepare;

  beforeAll(async () => {
    DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string) {
      most = Math.max(most, sql.split('?').length - 1);
      return original.call(this, sql);
    } as typeof original;
    api = await makeJobsApp();
  });
  afterAll(async () => {
    DatabaseSync.prototype.prepare = original;
    await api.close();
  });

  async function manyImages(count: number): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = hex();
      ids.push(id);
      await api.db
        .insertInto('images_image')
        .values({
          id,
          file: '',
          filename: `${i}.png`,
          content_type: 'image/png',
          file_size: 0,
          content_hash: '',
          width: 1,
          height: 1,
          ai_detection_score: null,
          ai_detection_engine: '',
          ai_score_updated_at: null,
          ai_score_details: '[]',
          exif_data: '{}',
          notes: '',
          is_deleted: 0,
          deleted_at: null,
          created_at: dbTime(),
          folder_id: null,
          organization_id: 1,
          uploaded_by_id: 1,
        })
        .execute();
    }
    return ids;
  }

  it(
    'adds, removes and copies a batch of 1,000 images, creates a job over them, and bulk-deletes a long id list',
    async () => {
      const ids = await manyImages(1000);
      const batch = await api.json<{ id: string }>({
        method: 'POST',
        url: '/api/v1/batches/',
        payload: { name: 'big' },
      });
      most = 0;
      const added = await api.json<{ added: number; image_count: number }>({
        method: 'POST',
        url: `/api/v1/batches/${batch.body.id}/images/`,
        payload: { image_ids: ids.map(dashed) },
      });
      expect([added.status, added.body.added, added.body.image_count]).toEqual([200, 1000, 1000]);

      const copy = await api.json<{ id: string; image_count: number }>({
        method: 'POST',
        url: `/api/v1/batches/${batch.body.id}/duplicate/`,
        payload: {},
      });
      expect([copy.status, copy.body.image_count]).toEqual([201, 1000]);

      const job = await api.json({
        method: 'POST',
        url: '/api/v1/jobs/',
        payload: { image_ids: ids.map(dashed), output_format: 'png', quality: 90 },
      });
      expect(job.status).toBe(201);

      const unknown = Array.from({ length: 1200 }, () => dashed(hex()));
      const bulk = await api.json({
        method: 'POST',
        url: '/api/v1/jobs/bulk-delete/',
        payload: { job_ids: unknown },
      });
      expect([bulk.status, bulk.body]).toEqual([200, { deleted: 0 }]);

      const removed = await api.json<{ removed: number; image_count: number }>({
        method: 'DELETE',
        url: `/api/v1/batches/${batch.body.id}/images/`,
        payload: { image_ids: ids.map(dashed) },
      });
      expect([removed.status, removed.body.removed, removed.body.image_count]).toEqual([
        200, 1000, 0,
      ]);
      // the longest statement had a chunk's worth of ids and a few more parameters, not a thousand
      expect(most).toBeLessThanOrEqual(MAX_PARAMS + 20);
      expect(most).toBeGreaterThan(100);
    },
    limit(60_000),
  );

  it(
    'deletes a job whose outputs outnumber a chunk',
    async () => {
      const [image] = await manyImages(1);
      const job = await api.json<{ id: string }>({
        method: 'POST',
        url: '/api/v1/jobs/',
        payload: { image_ids: [dashed(image!)], output_format: 'png', quality: 90 },
      });
      const jobId = job.body.id.replaceAll('-', '');
      await api.db
        .updateTable('processing_processingjob')
        .set({ status: 'completed' })
        .where('id', '=', jobId)
        .execute();
      for (let i = 0; i < 900; i++) {
        await api.db
          .insertInto('images_outputimage')
          .values({
            id: hex(),
            kind: 'variant',
            file: '',
            preset_label: '',
            format: 'png',
            width: 1,
            height: 1,
            file_size: 0,
            quality: null,
            ai_detection_score: null,
            ai_detection_engine: '',
            ai_score_details: '[]',
            quality_metrics: '{}',
            exif_data: '{}',
            created_at: dbTime(),
            job_id: jobId,
            source_id: image!,
          })
          .execute();
      }
      most = 0;
      const deleted = await api.call({ method: 'DELETE', url: `/api/v1/jobs/${job.body.id}/` });
      expect(deleted.statusCode).toBe(204);
      const left = await api.db
        .selectFrom('images_outputimage')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .where('job_id', '=', jobId)
        .executeTakeFirstOrThrow();
      expect(Number(left.n)).toBe(0);
      expect(most).toBeLessThanOrEqual(MAX_PARAMS + 20);
    },
    limit(60_000),
  );
});
