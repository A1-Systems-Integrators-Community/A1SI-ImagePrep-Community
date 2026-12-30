// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `process_batch`, `batch_complete` and `_record_failure` on their own: what each does to the job row, without running
// an image.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dashed } from './helpers.js';
import { insertBatch } from './helpers.js';
import { world, type World } from './job-world.js';
import { sketchSource } from './sketch.js';

let w: World;
beforeEach(async () => {
  w = await world();
});
afterEach(async () => {
  await w.close();
});

const job = (id: string) =>
  w.db
    .selectFrom('processing_processingjob')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
const complete = async (id: string, results: unknown[], org = '1') => {
  await w.jobs.enqueue('processing.batch_complete', [results], {
    kwargs: { job_id: dashed(id), organization_id: org },
  });
  await w.jobs.runPending();
};
const ok = (n: number) => ({ status: 'success', image_id: `i${n}` });
const bad = (n: number) => ({ status: 'failed', image_id: `i${n}`, error: `boom ${n}` });

describe('processing.batch_complete', () => {
  it.each([
    ['completed', [ok(1), ok(2)], 2, 0],
    ['failed', [bad(1), bad(2)], 0, 2],
    ['partial', [ok(1), bad(2)], 1, 1],
  ])("sets %s from the members' results", async (status, results, done, failed) => {
    const id = await w.addJob({}, [], 1, 'running');
    await complete(id, results);
    const j = await job(id);
    expect([j.status, j.completed_images, j.failed_images]).toEqual([status, done, failed]);
    expect(j.completed_at).not.toBeNull();
  });

  it('does not count a skipped image as a failure, counts a result that is not an object, and lists the errors', async () => {
    const id = await w.addJob({}, [], 1, 'running');
    await complete(id, [
      ok(1),
      { status: 'skipped', image_id: 'i2', error: 'Job cancelled' },
      'weird',
      bad(3),
    ]);
    const j = await job(id);
    expect([j.status, j.completed_images, j.failed_images]).toEqual(['partial', 1, 2]);
    expect(JSON.parse(j.error_summary)).toEqual([
      { image_id: 'unknown', error: 'weird' },
      { image_id: 'i3', error: 'boom 3' },
    ]);
  });

  it('leaves a cancelled job cancelled, ignores a job that does not exist or belongs to another organization', async () => {
    const cancelled = await w.addJob({}, [], 1, 'cancelled');
    await complete(cancelled, [ok(1)]);
    expect((await job(cancelled)).status).toBe('cancelled');
    const other = await w.addJob({}, [], 1, 'running');
    await complete(other, [ok(1)], '2');
    expect((await job(other)).status).toBe('running');
    await w.jobs.enqueue('processing.batch_complete', [[ok(1)]], {
      kwargs: { job_id: dashed('0'.repeat(32)), organization_id: '1' },
    });
    await w.jobs.runPending();
  });
});

describe('processing.process_batch', () => {
  const start = async (id: string, org = '1') => {
    await w.jobs.enqueue('processing.process_batch', [dashed(id), org]);
    await w.jobs.runPending(['pipeline'], 1);
  };
  const queued = () =>
    w.db
      .selectFrom('taskqueue_queuedtask')
      .select(['args', 'group'])
      .where('name', '=', 'processing.process_single_image')
      .orderBy('created_at')
      .execute();

  it("sets the job running with its image count and queues one task per image, in the snapshot's order", async () => {
    const a = await w.addImage();
    const b = await w.addImage();
    const id = await w.addJob({ output_format: 'png', quality: 90 }, [b, a]);
    await start(id);
    const j = await job(id);
    expect([j.status, j.total_images, j.started_at === null]).toEqual(['running', 2, false]);
    const rows = await queued();
    expect(rows.map((r) => JSON.parse(r.args))).toEqual([
      [dashed(id), dashed(b), '1'],
      [dashed(id), dashed(a), '1'],
    ]);
    expect(new Set(rows.map((r) => r.group)).size).toBe(1);
  });

  it("takes the batch's images in their order when the snapshot names none", async () => {
    const a = await w.addImage();
    const b = await w.addImage();
    const batch = await insertBatch(w.db, 1, [a, b]);
    const id = await w.addJob({ output_format: 'png', quality: 90 }, []);
    await w.db
      .updateTable('processing_processingjob')
      .set({ batch_id: batch })
      .where('id', '=', id)
      .execute();
    await start(id);
    expect((await queued()).map((r) => JSON.parse(r.args)[1])).toEqual([dashed(a), dashed(b)]);
  });

  it("leaves a soft-deleted picture out of the batch's job (accepted.json A-30)", async () => {
    const a = await w.addImage();
    const gone = await w.addImage();
    const batch = await insertBatch(w.db, 1, [gone, a]);
    await w.db.updateTable('images_image').set({ is_deleted: 1 }).where('id', '=', gone).execute();
    const id = await w.addJob({ output_format: 'png', quality: 90 }, []);
    await w.db
      .updateTable('processing_processingjob')
      .set({ batch_id: batch })
      .where('id', '=', id)
      .execute();
    await start(id);
    expect((await job(id)).total_images).toBe(1);
    expect((await queued()).map((r) => JSON.parse(r.args)[1])).toEqual([dashed(a)]);
  });

  it("queues nothing for a cancelled job, for another organization's, or for one that does not exist", async () => {
    const a = await w.addImage();
    const cancelled = await w.addJob({}, [a], 1, 'cancelled');
    await start(cancelled);
    const foreign = await w.addJob({}, [a], 1);
    await start(foreign, '2');
    await start('0'.repeat(32));
    expect(await queued()).toEqual([]);
    expect((await job(foreign)).status).toBe('pending');
  });

  it("a limit for an upscale job is the model's: the members get the longer soft and hard limits", async () => {
    const { noUpscale } = await import('./job-world.js');
    await w.close();
    w = await world({ upscale: { ...noUpscale(), limits: () => [400, 430] } });
    const a = await w.addImage();
    const id = await w.addJob({ output_format: 'png', quality: 90, upscale_scale: 2 }, [a]);
    await start(id);
    const row = await w.db
      .selectFrom('taskqueue_queuedtask')
      .selectAll()
      .where('name', '=', 'processing.process_single_image')
      .executeTakeFirstOrThrow();
    expect([row.soft_time_limit, row.time_limit]).toEqual([400, 430]);
  });

  it("gives the members limits that grow with the job's largest image (A-J09)", async () => {
    await w.close();
    w = await world({ parts: [{ id: 'sketch', source: sketchSource() }] });
    const small = await w.addImage();
    const large = await w.addImage();
    const sketch = await w.addImage({ name: 'photo.skt' });
    const size = (id: string, width: number | null, height: number | null) =>
      w.db.updateTable('images_image').set({ width, height }).where('id', '=', id).execute();
    await size(large, 8160, 6120);
    const limitsOf = async (images: string[], options: Record<string, unknown> = {}) => {
      await w.db.deleteFrom('taskqueue_queuedtask').execute();
      await start(await w.addJob({ output_format: 'png', quality: 90, ...options }, images));
      const rows = await w.db
        .selectFrom('taskqueue_queuedtask')
        .select(['soft_time_limit', 'time_limit'])
        .where('name', '=', 'processing.process_single_image')
        .execute();
      return [...new Set(rows.map((r) => `${r.soft_time_limit}/${r.time_limit}`))].join();
    };
    expect(await limitsOf([small])).toBe('90/120');
    expect(await limitsOf([small, large])).toBe('900/930');
    // an original a module decodes, whatever its row says, and an unknown size count as the pixel limit
    expect(await limitsOf([sketch])).toBe('900/930');
    await size(small, null, null);
    expect(await limitsOf([small])).toBe('900/930');
    // an enlargement counts, and never past the pixel limit
    await size(small, 2000, 1500);
    expect(await limitsOf([small], { target_width: 8000, target_height: 6000 })).toBe('864/894');
    expect(await limitsOf([small], { target_width: 200_000 })).toBe('900/930');
  });

  it('a start the queue gave up on (crashed three times) marks a pending job failed, with the fixed text', async () => {
    const a = await w.addImage();
    const id = await w.addJob({}, [a]);
    const task = await w.jobs.enqueue('processing.process_batch', [dashed(id), '1']);
    await w.db
      .updateTable('taskqueue_queuedtask')
      .set({ kill_reason: 'crashed' })
      .where('id', '=', task)
      .execute();
    await w.jobs.runPending();
    const j = await job(id);
    expect(j.status).toBe('failed');
    expect(JSON.parse(j.error_summary)).toEqual([
      { error: 'The processing worker stopped unexpectedly.' },
    ]);
    // a job that had started is not touched by it
    const running = await w.addJob({}, [a], 1, 'running');
    const again = await w.jobs.enqueue('processing.process_batch', [dashed(running), '1']);
    await w.db
      .updateTable('taskqueue_queuedtask')
      .set({ kill_reason: 'crashed' })
      .where('id', '=', again)
      .execute();
    await w.jobs.runPending();
    expect((await job(running)).status).toBe('running');
  });
});

describe('recording a failure', () => {
  it("counts the image and appends to the summary, within the job's organization", async () => {
    const id = await w.addJob({}, [], 1, 'running');
    await w.run.recordFailure(dashed(id), 1, 'i1', 'first');
    await w.run.recordFailure(dashed(id), 1, 'i2', 'second');
    await w.run.recordFailure(dashed(id), 2, 'i3', 'another organization');
    const j = await job(id);
    expect(j.failed_images).toBe(2);
    expect(JSON.parse(j.error_summary)).toEqual([
      { image_id: 'i1', error: 'first' },
      { image_id: 'i2', error: 'second' },
    ]);
  });
});
