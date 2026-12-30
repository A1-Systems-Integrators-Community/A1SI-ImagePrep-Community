// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `images.score_image` and `images.score_batch` registered with the queue.
// The worker call is a fake `runIn` here (the real child is `worker-child.test.ts`); the point is the rows: every
// load within the task's organization, the score written back, a kind of file that has no score skipped, a worker that dies
// not swallowed.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunIn } from '@imageprep/contract';
import { migrate, openDatabase, type Db } from '@imageprep/db';
import { createJobs, type Jobs } from '@imageprep/jobs';
import { ProcError } from '@imageprep/procs';
import { createLibrary } from '@imageprep/storage';
import { registerScoringTasks } from '../src/index.js';
import { dashed, insertBatch, insertImage, insertOrg, photo } from './helpers.js';
import { sketchSource } from './sketch.js';

let db: Db;
let jobs: Jobs;
let dir: string;
let files: ReturnType<typeof createLibrary>;
let sent: { kind: string; payload: unknown; bytes: number }[];
let answer: () => Promise<unknown>;

const fakeRunIn: RunIn = async (kind, payload, limits) => {
  const input = limits.inputs?.[0];
  sent.push({ kind, payload, bytes: input?.data?.length ?? -1 });
  return (await answer()) as never;
};
const GOOD = {
  score: 0.4321,
  tests: [{ key: 'noise', label: 'Noise', score: 0.4, weight: 0.1 }],
};
const row = (id: string) =>
  db.selectFrom('images_image').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const result = async (id: string) =>
  JSON.parse(
    (
      await db
        .selectFrom('taskqueue_queuedtask')
        .select('result')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).result ?? 'null',
  );

beforeEach(async () => {
  db = await openDatabase({ path: ':memory:' });
  migrate(db);
  await insertOrg(db, 1);
  await insertOrg(db, 2);
  dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-score-'));
  files = createLibrary({ root: path.join(dir, 'library') });
  await files.start();
  jobs = createJobs({ db, schedules: {}, runIn: fakeRunIn });
  registerScoringTasks(jobs, { db, files, kinds: [sketchSource()] });
  sent = [];
  answer = async () => GOOD;
});
afterEach(async () => {
  await db.destroy();
  rmSync(dir, { recursive: true, force: true });
});

async function stored(org: number, name = 'photo.jpg', data?: Buffer) {
  const id = await insertImage(db, {
    org,
    key: `${org}/img-${Math.random().toString(36).slice(2)}/${name}`,
  });
  const { file } = await row(id);
  await files.put(file, data ?? (await photo()));
  return id;
}

describe('images.score_image', () => {
  it('scores the stored file in a worker and writes the score, the engine and the details', async () => {
    const id = await stored(1);
    const task = await jobs.enqueue('images.score_image', [dashed(id), '1']);
    await jobs.runPending();
    const image = await row(id);
    expect([image.ai_detection_score, image.ai_detection_engine]).toEqual([
      0.4321,
      'heuristic-v2.1',
    ]);
    expect(JSON.parse(image.ai_score_details)).toEqual(GOOD.tests);
    expect(image.ai_score_updated_at).not.toBeNull();
    expect(await result(task)).toMatchObject({ status: 'success', score: 0.4321 });
    // the worker was handed the bytes as its staged input, under the kind the pipeline uses
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      kind: 'pipeline',
      payload: { op: 'score', input: 'input.bin' },
    });
    expect(sent[0]!.bytes).toBeGreaterThan(100);
  });

  it('is registered on the pipeline queue, away from the thumbnails, with its limits', () => {
    expect(jobs.task('images.score_image')!.definition).toMatchObject({
      queue: 'pipeline',
      softTimeLimitSeconds: 120,
      timeLimitSeconds: 150,
      maxRetries: 3,
      retryDelaySeconds: 10,
    });
    expect(jobs.task('images.score_batch')!.definition).toMatchObject({ queue: 'quick' });
    expect(
      jobs.task('images.score_image')!.definition.retryOn!(
        Object.assign(new Error(), { code: 'EIO' }),
      ),
    ).toBe(true);
    expect(jobs.task('images.score_image')!.definition.retryOn!(new Error('x'))).toBe(false);
  });

  it("never loads another organization's image, a deleted one or an unreadable id", async () => {
    const foreign = await stored(2);
    const deleted = await insertImage(db, { org: 1, deleted: true });
    const ids = [
      await jobs.enqueue('images.score_image', [dashed(foreign), '1']),
      await jobs.enqueue('images.score_image', [dashed(deleted), '1']),
      await jobs.enqueue('images.score_image', ['not-an-id', '1']),
      await jobs.enqueue('images.score_image', [dashed(foreign), 'abc']),
    ];
    await jobs.runPending();
    for (const id of ids) {
      expect(await result(id)).toEqual({
        status: 'failed',
        image_id: expect.any(String),
        error: 'Image not found',
      });
    }
    expect((await row(foreign)).ai_detection_score).toBeNull();
    expect(sent).toHaveLength(0);
  });

  it("skips a module's kind of file by its stored key, with the kind's reason, and reports a missing file", async () => {
    const sketch = await insertImage(db, { org: 1, key: '1/sketch-1/PAGE_0001.SKT' });
    const missing = await insertImage(db, { org: 1 });
    const a = await jobs.enqueue('images.score_image', [dashed(sketch), '1']);
    const b = await jobs.enqueue('images.score_image', [dashed(missing), '1']);
    await jobs.runPending();
    expect(await result(a)).toMatchObject({ status: 'skipped', reason: 'A sketch has no score.' });
    expect(await result(b)).toMatchObject({ status: 'failed' });
    expect(sent).toHaveLength(0);
  });

  it('a worker that answers wrongly fails the score and writes nothing', async () => {
    const id = await stored(1);
    answer = async () => ({ score: 'high' });
    const task = await jobs.enqueue('images.score_image', [dashed(id), '1']);
    await jobs.runPending();
    expect((await result(task)).status).toBe('failed');
    expect((await row(id)).ai_detection_score).toBeNull();
  });

  it('a worker that dies is a crash of the task, not a failed score: the row is queued again', async () => {
    const id = await stored(1);
    answer = async () => {
      throw new ProcError('crashed', 'the worker died');
    };
    const task = await jobs.enqueue('images.score_image', [dashed(id), '1']);
    await jobs.runPending(['pipeline'], 1);
    const queued = await db
      .selectFrom('taskqueue_queuedtask')
      .select(['status', 'crashes'])
      .where('id', '=', task)
      .executeTakeFirstOrThrow();
    expect(queued).toEqual({ status: 'queued', crashes: 1 });
  });
});

describe('images.score_batch', () => {
  it("queues a score for each of the batch's live images of its organization", async () => {
    const a = await stored(1);
    const b = await stored(1);
    const gone = await insertImage(db, { org: 1, deleted: true });
    const batch = await insertBatch(db, 1, [a, b, gone]);
    const task = await jobs.enqueue('images.score_batch', [dashed(batch), '1']);
    await jobs.runPending(['quick']);
    expect(await result(task)).toMatchObject({ status: 'dispatched', dispatched: 2 });
    const queued = await db
      .selectFrom('taskqueue_queuedtask')
      .select(['args', 'queue'])
      .where('name', '=', 'images.score_image')
      .execute();
    expect(queued.map((q) => q.queue)).toEqual(['pipeline', 'pipeline']);
    expect(queued.map((q) => JSON.parse(q.args)[0]).sort()).toEqual([dashed(a), dashed(b)].sort());
  });

  it("an empty batch is skipped, and another organization's batch is not found", async () => {
    const empty = await insertBatch(db, 1, []);
    const foreign = await insertBatch(db, 2, [await stored(2)]);
    const a = await jobs.enqueue('images.score_batch', [dashed(empty), '1']);
    const b = await jobs.enqueue('images.score_batch', [dashed(foreign), '1']);
    const c = await jobs.enqueue('images.score_batch', ['nope', '1']);
    await jobs.runPending(['quick']);
    expect(await result(a)).toMatchObject({ status: 'skipped', dispatched: 0 });
    expect(await result(b)).toMatchObject({ status: 'failed', error: 'Batch not found' });
    expect(await result(c)).toMatchObject({ status: 'failed', error: 'Batch not found' });
  });
});
