// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `GET /library/busy/`: what the shell asks before it quits on a closed window.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hex, insertImage, MAIN_TOKEN, makeJobsApp, type TestApi } from './helpers.js';

let api: TestApi;

beforeEach(async () => {
  api = await makeJobsApp();
});
afterEach(async () => {
  await api.close();
});

const ask = (headers: Record<string, string>) =>
  api.call({ method: 'GET', url: '/api/v1/library/busy/', session: false, headers });
const main = { 'x-imageprep-main-token': MAIN_TOKEN };

const insertJob = (over: object) =>
  api.db
    .insertInto('processing_processingjob')
    .values({
      id: hex(),
      name: '',
      options_snapshot: '{}',
      status: 'pending',
      total_images: 0,
      completed_images: 0,
      failed_images: 0,
      error_summary: '[]',
      started_at: null,
      completed_at: null,
      created_at: '2026-12-28 10:00:00.000000',
      batch_id: null,
      created_by_id: 1,
      organization_id: 1,
      preset_id: null,
      ...over,
    })
    .execute();

describe('GET /library/busy/', () => {
  it('says whether work is queued or running, with no session', async () => {
    expect((await ask(main)).json()).toEqual({ busy: false, progress: null });
    await api.jobs.enqueue('images.score_batch', [[]]);
    const answer = await ask(main);
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toEqual({ busy: true, progress: null });
  });

  it('says what share of the pictures is done, which never goes back when the next job starts', async () => {
    const job = (status: string, created: string, over: object = {}) =>
      insertJob({
        status,
        total_images: 10,
        created_at: `2026-12-28 10:0${created}:00.000000`,
        ...over,
      });
    const share = async () => (await ask(main)).json<{ progress: number | null }>().progress;
    const ended = (at: string) => ({ completed_at: `2026-12-28 10:0${at}:00.000000` });
    // Long over, and cancelled: neither has anything to do with what runs now
    await job('completed', '0', ended('1'));
    await job('cancelled', '2', ended('6'));
    expect(await share()).toBeNull();
    await job('running', '3', { completed_images: 4, failed_images: 1, image_progress: 0.5 });
    // One that waits doesn't know its number yet: it is the pictures it was given
    const waits = {
      total_images: 0,
      options_snapshot: JSON.stringify({ image_ids: Array(10).fill('x') }),
    };
    await job('pending', '4', waits);
    expect(await share()).toBeCloseTo(5.5 / 20);
    // The first of the two is done, five minutes on
    await api.db
      .updateTable('processing_processingjob')
      .set({ status: 'partial', ...ended('8') })
      .where('status', '=', 'running')
      .execute();
    expect(await share()).toBeCloseTo(0.5);
    // A third, asked for before the second ended: the first still counts, though it ended before the third was made
    await job('pending', '9', waits);
    await api.db
      .updateTable('processing_processingjob')
      .set({ status: 'completed', total_images: 10, completed_at: '2026-12-28 10:09:30.000000' })
      .where('created_at', '=', '2026-12-28 10:04:00.000000')
      .execute();
    expect(await share()).toBeCloseTo(20 / 30);
  });

  it('counts a waiting batch by the pictures that are in it', async () => {
    const batch = await api.json<{ id: string }>({
      method: 'POST',
      url: '/api/v1/batches/',
      payload: { name: 'Shop' },
    });
    const waiting = { batch_id: batch.body.id.replaceAll('-', '') };
    await insertJob(waiting);
    const share = async () => (await ask(main)).json<{ progress: number | null }>().progress;
    // An empty one: no share yet, rather than a division by nothing
    expect(await share()).toBe(0);
    const pictures = await Promise.all(['a', 'b', 'c'].map(() => insertImage(api)));
    const added = await api.call({
      method: 'POST',
      url: `/api/v1/batches/${batch.body.id}/images/`,
      payload: { image_ids: pictures },
    });
    expect(added.statusCode).toBeLessThan(300);
    // The three of it, beside one done of another job's one
    await insertJob({ status: 'running', total_images: 1, completed_images: 1 });
    expect(await share()).toBeCloseTo(1 / 4);
  });

  it('is the main process’s alone', async () => {
    for (const headers of [{}, { 'x-imageprep-main-token': 'N'.repeat(43) }]) {
      expect((await ask(headers as Record<string, string>)).statusCode).toBe(403);
    }
    expect((await api.call({ method: 'GET', url: '/api/v1/library/busy/' })).statusCode).toBe(403);
  });
});
