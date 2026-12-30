// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The job routes other than create: the list, the detail, rename, delete, bulk delete, download, cancel and the
// estimate. Jobs, outputs and history are inserted directly.
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { toDbDate } from '@imageprep/db';
import { readZip } from '@imageprep/storage';
import type { UpscaleEstimatePort } from '../src/index.js';
import { jobSeams, parseUuid } from '../src/routes/jobs.js';
import { dashed, hex, insertImage, makeJobsApp, otherOrg, png, type TestApi } from './helpers.js';
import {
  insertHistory,
  insertJob,
  insertOutput,
  insertPreset,
  insertRunningTask,
  jobRow,
} from './jobs-routes-helpers.js';

async function zipNames(body: Buffer): Promise<string[]> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'zipcheck-'));
  const file = path.join(dir, 'z.zip');
  await writeFile(file, body);
  const handle = await open(file, 'r');
  try {
    const reader = await readZip(handle, { maxEntries: 1000 });
    return (await reader.list()).map((e) => e.name);
  } finally {
    await handle.close();
    await rm(dir, { recursive: true, force: true });
  }
}

let api: TestApi;
let preset: string;

describe('job routes', () => {
  beforeEach(async () => {
    api = await makeJobsApp({ api: { seed: false } });
    preset = await insertPreset(api, { name: 'Custom Preset' });
  });
  afterEach(async () => {
    jobSeams.afterLoad = null;
    await api.close();
  });

  describe('retrieving a job', () => {
    it('retrieve with progress', async () => {
      const job = await insertJob(api, {
        presetId: preset,
        status: 'running',
        total: 4,
        completed: 1,
      });
      await api.db
        .updateTable('processing_processingjob')
        .set({ image_progress: 0.5 })
        .where('id', '=', job)
        .execute();
      const r = await api.json({ method: 'GET', url: `/api/v1/jobs/${dashed(job)}/` });
      expect(r.status).toBe(200);
      expect(r.body.progress_percent).toBe(37.5);
      expect(r.body.preset_name).toBe('Custom Preset');
      expect(r.body.created_by_username).toMatch(/^local-/);
      expect(Object.keys(r.body)).toEqual([
        'id',
        'name',
        'organization',
        'created_by',
        'created_by_username',
        'batch',
        'preset',
        'preset_name',
        'options_snapshot',
        'status',
        'total_images',
        'completed_images',
        'failed_images',
        'progress_percent',
        'stage',
        'image_progress',
        'image_eta_seconds',
        'error_summary',
        'started_at',
        'completed_at',
        'created_at',
      ]);
    });

    it('a malformed id is "Not found.", a missing one names the model', async () => {
      expect((await api.json({ method: 'GET', url: '/api/v1/jobs/nope/' })).body).toEqual({
        detail: 'Not found.',
      });
      expect((await api.json({ method: 'GET', url: `/api/v1/jobs/${hex()}/` })).body).toEqual({
        detail: 'No ProcessingJob matches the given query.',
      });
    });
  });

  describe('cancelling a job', () => {
    it('cancel pending job', async () => {
      const job = await insertJob(api, { presetId: preset });
      const r = await api.json({ method: 'POST', url: `/api/v1/jobs/${dashed(job)}/cancel/` });
      expect(r.status).toBe(200);
      expect(r.body.status).toBe('cancelled');
    });

    it('a finished job cannot be cancelled: refused with a code', async () => {
      const job = await insertJob(api, { presetId: preset, status: 'completed' });
      const r = await api.json({ method: 'POST', url: `/api/v1/jobs/${dashed(job)}/cancel/` });
      expect(r).toEqual({
        status: 400,
        body: {
          detail: "Cannot cancel a job with status 'completed'.",
          code: 'job_not_cancellable',
        },
      });
    });

    it("cancel marks the job and starts the worker's clock", async () => {
      const job = await insertJob(api, { status: 'running', total: 1 });
      const other = await insertJob(api, { status: 'running', total: 1 });
      const mine = await insertRunningTask(api, 'processing.process_single_image', [
        dashed(job),
        'i',
        '1',
      ]);
      const theirs = await insertRunningTask(api, 'processing.process_single_image', [
        dashed(other),
        'i',
        'o',
      ]);
      const r = await api.json({ method: 'POST', url: `/api/v1/jobs/${dashed(job)}/cancel/` });
      expect(r.status).toBe(200);
      expect([r.body.status, r.body.stage, r.body.image_progress]).toEqual([
        'cancelled',
        'Cancelled',
        0,
      ]);
      expect(r.body.completed_at).not.toBeNull();
      const stamp = async (id: string) =>
        (
          await api.db
            .selectFrom('taskqueue_queuedtask')
            .select('cancel_requested_at')
            .where('id', '=', id)
            .executeTakeFirstOrThrow()
        ).cancel_requested_at;
      expect(await stamp(mine)).not.toBeNull();
      expect(await stamp(theirs)).toBeNull();
    });

    it('a job that finishes between the load and the update is not cancelled', async () => {
      const job = await insertJob(api, { status: 'running' });
      jobSeams.afterLoad = async () => {
        await api.db
          .updateTable('processing_processingjob')
          .set({ status: 'completed' })
          .where('id', '=', job)
          .execute();
      };
      const r = await api.json({ method: 'POST', url: `/api/v1/jobs/${dashed(job)}/cancel/` });
      expect([r.status, r.body.code]).toEqual([400, 'job_not_cancellable']);
      expect((await jobRow(api, job))!.status).toBe('completed');
    });

    it("another organization's job is not found", async () => {
      const org = await otherOrg(api.db);
      const foreign = await insertJob(api, { org, status: 'running' });
      expect(
        (await api.call({ method: 'POST', url: `/api/v1/jobs/${dashed(foreign)}/cancel/` }))
          .statusCode,
      ).toBe(404);
      expect((await jobRow(api, foreign))!.status).toBe('running');
    });

    it('an owner may cancel', async () => {
      const job = await insertJob(api, { status: 'running' });
      expect(
        (await api.call({ method: 'POST', url: `/api/v1/jobs/${dashed(job)}/cancel/` })).statusCode,
      ).toBe(200);
    });

    it('only an admin or owner: a member who is not, or no organization, gets the message', async () => {
      const job = await insertJob(api, { status: 'running' });
      const refused = {
        status: 403,
        body: { detail: 'You must be an admin or owner of this organization.' },
      };
      expect(
        await api.json({ method: 'POST', url: `/api/v1/jobs/${dashed(job)}/cancel/`, org: null }),
      ).toEqual(refused);
      await api.db.updateTable('accounts_organizationmembership').set({ role: 'member' }).execute();
      expect(
        await api.json({ method: 'POST', url: `/api/v1/jobs/${dashed(job)}/cancel/` }),
      ).toEqual(refused);
      expect((await jobRow(api, job))!.status).toBe('running');
    });
  });

  describe('the job list and its edge cases', () => {
    it('list returns org scoped jobs', async () => {
      const org = await otherOrg(api.db);
      const mine = await insertJob(api, { presetId: preset });
      await insertJob(api, { org });
      const r = await api.json<{ results: { id: string }[]; next: null; previous: null }>({
        method: 'GET',
        url: '/api/v1/jobs/',
      });
      expect(r.status).toBe(200);
      expect(r.body.results.map((j) => j.id)).toEqual([dashed(mine)]);
      expect([r.body.next, r.body.previous]).toEqual([null, null]);
    });

    it('list unauthenticated returns 401', async () => {
      expect(
        (await api.call({ method: 'GET', url: '/api/v1/jobs/', session: false })).statusCode,
      ).toBe(401);
    });

    it('without an organization the list is refused', async () => {
      expect((await api.call({ method: 'GET', url: '/api/v1/jobs/', org: null })).statusCode).toBe(
        403,
      );
    });

    it('the status filter', async () => {
      const pending = await insertJob(api, { status: 'pending' });
      await insertJob(api, { status: 'completed' });
      const r = await api.json<{ results: { id: string; status: string }[] }>({
        method: 'GET',
        url: '/api/v1/jobs/?status=pending',
      });
      expect(r.body.results.map((j) => [j.id, j.status])).toEqual([[dashed(pending), 'pending']]);
    });

    it('the batch filter', async () => {
      const batch = hex();
      await api.db
        .insertInto('batches_batch')
        .values({
          id: batch,
          name: 'Filter Batch',
          description: '',
          image_count: 0,
          created_at: toDbDate(new Date()),
          updated_at: toDbDate(new Date()),
          created_by_id: 1,
          organization_id: 1,
        })
        .execute();
      const batched = await insertJob(api, { batchId: batch });
      await insertJob(api, {});
      const r = await api.json<{ results: { id: string; batch: string }[] }>({
        method: 'GET',
        url: `/api/v1/jobs/?batch_id=${dashed(batch)}`,
      });
      expect(r.body.results.map((j) => [j.id, j.batch])).toEqual([
        [dashed(batched), dashed(batch)],
      ]);
      // the hex form is read too
      const bare = await api.json<{ results: unknown[] }>({
        method: 'GET',
        url: `/api/v1/jobs/?batch_id=${batch}`,
      });
      expect(bare.body.results).toHaveLength(1);
    });

    it('A-J11: a batch_id that is not a UUID is a 400', async () => {
      const r = await api.call({ method: 'GET', url: '/api/v1/jobs/?batch_id=nope' });
      expect([r.statusCode, r.json()]).toEqual([400, { batch_id: ['Must be a valid UUID.'] }]);
    });

    it('pages by -created_at, 50 at a time', async () => {
      for (let i = 0; i < 52; i++) await insertJob(api, {});
      const first = await api.json<{ results: unknown[]; next: string }>({
        method: 'GET',
        url: '/api/v1/jobs/',
      });
      expect(first.body.results).toHaveLength(50);
      const url = new URL(first.body.next);
      const second = await api.json<{ results: unknown[]; next: null }>({
        method: 'GET',
        url: `${url.pathname}${url.search}`,
      });
      expect(second.body.results).toHaveLength(2);
      expect(second.body.next).toBeNull();
    });

    it('PUT is not served (http_method_names leave it out)', async () => {
      const job = await insertJob(api, {});
      const r = await api.call({
        method: 'PUT',
        url: `/api/v1/jobs/${dashed(job)}/`,
        payload: { name: 'x' },
      });
      expect(r.statusCode).toBe(405);
    });
  });

  describe('renaming a job', () => {
    it('a rename succeeds, persists and changes no other field', async () => {
      const job = await insertJob(api, { status: 'completed', total: 1, completed: 1 });
      const r = await api.json({
        method: 'PATCH',
        url: `/api/v1/jobs/${dashed(job)}/`,
        payload: { name: 'My Custom Name', status: 'pending', total_images: 9 },
      });
      expect([r.status, r.body.name]).toEqual([200, 'My Custom Name']);
      const row = (await jobRow(api, job))!;
      expect([row.name, row.status, row.total_images]).toEqual(['My Custom Name', 'completed', 1]);
    });

    it('rename pending job succeeds', async () => {
      const job = await insertJob(api, {});
      const r = await api.json({
        method: 'PATCH',
        url: `/api/v1/jobs/${dashed(job)}/`,
        payload: { name: 'Named Pending Job' },
      });
      expect([r.status, r.body.name]).toEqual([200, 'Named Pending Job']);
    });

    it('rename to empty string', async () => {
      const job = await insertJob(api, { name: 'Had a Name', status: 'completed' });
      const r = await api.json({
        method: 'PATCH',
        url: `/api/v1/jobs/${dashed(job)}/`,
        payload: { name: '' },
      });
      expect([r.status, r.body.name]).toEqual([200, '']);
    });

    it('rename nonexistent job returns 404', async () => {
      const r = await api.call({
        method: 'PATCH',
        url: `/api/v1/jobs/${dashed(hex())}/`,
        payload: { name: 'Ghost' },
      });
      expect(r.statusCode).toBe(404);
    });

    it('the name: stripped, at most 255, no NUL, not a list', async () => {
      const job = await insertJob(api, {});
      const patch = (name: unknown) =>
        api.json({ method: 'PATCH', url: `/api/v1/jobs/${dashed(job)}/`, payload: { name } });
      expect((await patch('  padded  ')).body.name).toBe('padded');
      expect((await patch(12)).body.name).toBe('12');
      expect(await patch('x'.repeat(256))).toEqual({
        status: 400,
        body: { name: ['Ensure this field has no more than 255 characters.'] },
      });
      expect((await patch('a\u0000b')).body).toEqual({
        name: ['Null characters are not allowed.'],
      });
      expect((await patch(['a'])).status).toBe(400);
    });
  });

  describe('deleting a job', () => {
    it('delete completed job succeeds', async () => {
      const job = await insertJob(api, { status: 'completed' });
      expect(
        (await api.call({ method: 'DELETE', url: `/api/v1/jobs/${dashed(job)}/` })).statusCode,
      ).toBe(204);
      expect(await jobRow(api, job)).toBeUndefined();
    });

    it('a delete removes the output images (and their files) and the processing history', async () => {
      const job = await insertJob(api, { status: 'completed' });
      const image = await insertImage(api);
      const output = await insertOutput(api, job, image, { data: png() });
      const history = await insertHistory(api, job, image, output);
      // another job's history row that names this output keeps its row, with no output (SET_NULL)
      const otherJob = await insertJob(api, { status: 'completed' });
      const otherHistory = await insertHistory(api, otherJob, image, output);
      const key = `1/outputs/${image}/${output}.jpeg`;
      expect(await api.lib.exists(key)).toBe(true);
      expect(
        (await api.call({ method: 'DELETE', url: `/api/v1/jobs/${dashed(job)}/` })).statusCode,
      ).toBe(204);
      expect(
        await api.db
          .selectFrom('images_outputimage')
          .select('id')
          .where('id', '=', output)
          .executeTakeFirst(),
      ).toBeUndefined();
      expect(
        await api.db
          .selectFrom('processing_processinghistory')
          .select('id')
          .where('id', '=', history)
          .executeTakeFirst(),
      ).toBeUndefined();
      const kept = await api.db
        .selectFrom('processing_processinghistory')
        .select('output_id')
        .where('id', '=', otherHistory)
        .executeTakeFirstOrThrow();
      expect(kept.output_id).toBeNull();
      expect(await api.lib.exists(key)).toBe(false);
    });

    it.each(['failed', 'cancelled', 'partial'])('a %s job is deleted', async (status) => {
      const job = await insertJob(api, { status });
      expect(
        (await api.call({ method: 'DELETE', url: `/api/v1/jobs/${dashed(job)}/` })).statusCode,
      ).toBe(204);
    });

    it.each(['pending', 'running'])(
      'deleting a %s job is a 400 with a list body',
      async (status) => {
        const job = await insertJob(api, { status });
        expect(await api.json({ method: 'DELETE', url: `/api/v1/jobs/${dashed(job)}/` })).toEqual({
          status: 400,
          body: [`Cannot delete a job with status '${status}'. Cancel it first.`],
        });
        expect(await jobRow(api, job)).toBeDefined();
      },
    );

    it('delete nonexistent job returns 404', async () => {
      expect(
        (await api.call({ method: 'DELETE', url: `/api/v1/jobs/${dashed(hex())}/` })).statusCode,
      ).toBe(404);
    });
  });

  describe('bulk delete', () => {
    const bulk = (payload: unknown) =>
      api.json({ method: 'POST', url: '/api/v1/jobs/bulk-delete/', payload: payload as object });

    it('bulk delete terminal jobs succeeds', async () => {
      const jobs = [
        await insertJob(api, { status: 'completed' }),
        await insertJob(api, { status: 'failed' }),
        await insertJob(api, { status: 'cancelled' }),
      ];
      expect(await bulk({ job_ids: jobs.map(dashed) })).toEqual({
        status: 200,
        body: { deleted: 3 },
      });
      for (const j of jobs) expect(await jobRow(api, j)).toBeUndefined();
    });

    it('bulk delete skips non terminal jobs', async () => {
      const completed = await insertJob(api, { status: 'completed' });
      const pending = await insertJob(api, { status: 'pending' });
      expect((await bulk({ job_ids: [dashed(completed), dashed(pending)] })).body).toEqual({
        deleted: 1,
      });
      expect(await jobRow(api, completed)).toBeUndefined();
      expect(await jobRow(api, pending)).toBeDefined();
    });

    it('a bulk delete removes the outputs and the history', async () => {
      const job = await insertJob(api, { status: 'completed' });
      const image = await insertImage(api);
      const output = await insertOutput(api, job, image);
      const history = await insertHistory(api, job, image);
      expect((await bulk({ job_ids: [dashed(job)] })).status).toBe(200);
      expect(
        await api.db
          .selectFrom('images_outputimage')
          .select('id')
          .where('id', '=', output)
          .executeTakeFirst(),
      ).toBeUndefined();
      expect(
        await api.db
          .selectFrom('processing_processinghistory')
          .select('id')
          .where('id', '=', history)
          .executeTakeFirst(),
      ).toBeUndefined();
    });

    it('an empty or missing job_ids is a 400', async () => {
      const refused = { status: 400, body: { detail: 'job_ids required.' } };
      expect(await bulk({ job_ids: [] })).toEqual(refused);
      expect(await bulk({})).toEqual(refused);
    });

    it('bulk delete nonexistent ids returns zero', async () => {
      expect((await bulk({ job_ids: [dashed(hex()), dashed(hex())] })).body).toEqual({
        deleted: 0,
      });
    });

    it("another organization's job is never deleted", async () => {
      const org = await otherOrg(api.db);
      const foreign = await insertJob(api, { org, status: 'completed' });
      expect((await bulk({ job_ids: [dashed(foreign)] })).body).toEqual({ deleted: 0 });
      expect(await jobRow(api, foreign)).toBeDefined();
    });

    it('A-J12: a 400 for an id that cannot be read and a body that is not an object', async () => {
      for (const body of [{ job_ids: ['nope'] }, { job_ids: 'abc' }, { job_ids: 5 }]) {
        const r = await bulk(body);
        expect([r.status, r.body]).toEqual([400, { job_ids: ['Must be a valid UUID.'] }]);
      }
      expect((await bulk([1])).body).toEqual({
        non_field_errors: ['Invalid data. Expected a dictionary, but got list.'],
      });
    });
  });

  describe('downloading a job', () => {
    it('the download is a streaming ZIP: oldest first, a repeated name numbered, a deleted source left out', async () => {
      const job = await insertJob(api, { status: 'completed' });
      const image = await insertImage(api, { filename: 'job_test.png' });
      const gone = await insertImage(api, { filename: 'gone.png', isDeleted: true });
      await insertOutput(api, job, image, { data: png(), label: '400x400' });
      await insertOutput(api, job, image, { data: png(), label: '400x400' });
      await insertOutput(api, job, gone, { data: png(), label: '400x400' });
      const r = await api.call({ method: 'GET', url: `/api/v1/jobs/${dashed(job)}/download/` });
      expect(r.statusCode).toBe(200);
      expect(r.headers['content-type']).toBe('application/zip');
      expect(r.headers['content-disposition']).toBe(
        `attachment; filename="job-${dashed(job).slice(0, 8)}_outputs.zip"`,
      );
      expect(await zipNames(r.rawPayload)).toEqual([
        'job_test_400x400.jpeg',
        'job_test_400x400 (2).jpeg',
      ]);
    });

    it('a job without outputs is a 404', async () => {
      const job = await insertJob(api, { status: 'completed' });
      expect(
        await api.json({ method: 'GET', url: `/api/v1/jobs/${dashed(job)}/download/` }),
      ).toEqual({
        status: 404,
        body: { detail: 'No output images for this job.' },
      });
    });

    it('download nonexistent job returns 404', async () => {
      expect(
        (await api.call({ method: 'GET', url: `/api/v1/jobs/${dashed(hex())}/download/` }))
          .statusCode,
      ).toBe(404);
    });

    it('download uses job name in filename', async () => {
      const job = await insertJob(api, { status: 'completed', name: 'My Export' });
      const image = await insertImage(api);
      await insertOutput(api, job, image, { data: png() });
      const r = await api.call({ method: 'GET', url: `/api/v1/jobs/${dashed(job)}/download/` });
      expect(r.headers['content-disposition']).toContain('My_Export_outputs.zip');
    });

    it('download skips outputs with empty file name', async () => {
      const job = await insertJob(api, { status: 'completed' });
      const image = await insertImage(api, { filename: 'proc_test.png' });
      await insertOutput(api, job, image, { file: '' });
      await insertOutput(api, job, image, { data: png(), label: 'real' });
      const r = await api.call({ method: 'GET', url: `/api/v1/jobs/${dashed(job)}/download/` });
      expect(r.statusCode).toBe(200);
      expect(await zipNames(r.rawPayload)).toEqual(['proc_test_real_400x400.jpeg']);
    });
  });

  describe('the job name in responses', () => {
    it('the list and the detail include the name, which defaults to an empty string', async () => {
      const named = await insertJob(api, { status: 'completed', name: 'Listed Job' });
      const unnamed = await insertJob(api, { status: 'completed' });
      const list = await api.json<{ results: { name: string }[] }>({
        method: 'GET',
        url: '/api/v1/jobs/',
      });
      expect(list.body.results.map((j) => j.name)).toEqual(['', 'Listed Job']);
      expect(
        (await api.json({ method: 'GET', url: `/api/v1/jobs/${dashed(named)}/` })).body.name,
      ).toBe('Listed Job');
      expect(
        (await api.json({ method: 'GET', url: `/api/v1/jobs/${dashed(unnamed)}/` })).body.name,
      ).toBe('');
    });
  });
});

/** A stand-in for `upscale_estimate`: 128 px tiles, 3 s a tile until measured, Lanczos past 2 MP of input. */
function fakeEstimate(state: { calibrated: boolean; secondsPerTile: number }): UpscaleEstimatePort {
  return {
    scales: [2, 3, 4],
    estimate(width, height, scale) {
      if (width * scale * height * scale > 50_000_000) {
        throw new RangeError(
          `the output would be ${width * scale} x ${height * scale}, past the 50 MP limit`,
        );
      }
      if (width * height > 2_000_000) {
        return {
          backend: 'lanczos',
          reason_code: 'input_too_large',
          tiles: 0,
          seconds: 1,
          calibrated: true,
          is_estimate: true,
        };
      }
      const tiles = Math.ceil(width / 128) * Math.ceil(height / 128);
      return {
        backend: 'realesrgan',
        tiles,
        seconds: Math.round(tiles * state.secondsPerTile),
        calibrated: state.calibrated,
        is_estimate: true,
      };
    },
  };
}

describe('the upscale estimate', () => {
  const URL = '/api/v1/jobs/estimate/';
  let state: { calibrated: boolean; secondsPerTile: number };
  const tasks = () =>
    api.db
      .selectFrom('taskqueue_queuedtask')
      .selectAll()
      .where('name', '=', 'processing.calibrate_upscale')
      .execute();

  beforeEach(async () => {
    state = { calibrated: false, secondsPerTile: 3 };
    api = await makeJobsApp({ api: { seed: false, estimate: fakeEstimate(state) } });
  });
  afterEach(() => api.close());

  it('estimate queues the measurement once', async () => {
    const first = await api.json({ method: 'GET', url: `${URL}?width=1024&height=1024&scale=4` });
    expect(first.status).toBe(200);
    expect([first.body.tiles, first.body.calibrated, first.body.calibrating]).toEqual([
      64,
      false,
      true,
    ]);
    await api.call({ method: 'GET', url: `${URL}?width=512&height=512&scale=2` });
    expect(await tasks()).toHaveLength(1);
  });

  it('a finished measurement is not queued again for ten minutes', async () => {
    const query = `${URL}?width=1024&height=1024&scale=4`;
    await api.call({ method: 'GET', url: query });
    const finish = (ms: number) =>
      api.db
        .updateTable('taskqueue_queuedtask')
        .set({
          status: 'done',
          finished_at: toDbDate(new Date(api.deps.clock.now().getTime() - ms)),
          result: '{"status": "success"}',
        })
        .execute();
    await finish(0);
    expect((await api.json({ method: 'GET', url: query })).body.calibrating).toBe(true);
    expect(await tasks()).toHaveLength(1);
    await finish(11 * 60 * 1000);
    await api.call({ method: 'GET', url: query });
    expect(await tasks()).toHaveLength(2);
  });

  it.each([
    ['a skipped measurement stops the calibrating answer', 'done', '{"status": "skipped"}'],
    ['a failed measurement does the same', 'failed', '{"status": "failed"}'],
  ])('%s', async (_name, status, result) => {
    const query = `${URL}?width=1024&height=1024&scale=4`;
    await api.call({ method: 'GET', url: query });
    await api.db
      .updateTable('taskqueue_queuedtask')
      .set({ status, finished_at: toDbDate(api.deps.clock.now()), result })
      .execute();
    const r = await api.json({ method: 'GET', url: query });
    expect([
      r.body.calibrating,
      r.body.backend,
      r.body.reason_code,
      r.body.tiles,
      r.body.calibrated,
    ]).toEqual([false, 'lanczos', 'model_failed', 0, true]);
    expect(await tasks()).toHaveLength(1);
  });

  it('calibrated answer queues nothing', async () => {
    state.calibrated = true;
    state.secondsPerTile = 2;
    const r = await api.json({ method: 'GET', url: `${URL}?width=1024&height=1024&scale=4` });
    expect([r.body.calibrated, r.body.calibrating, r.body.seconds]).toEqual([true, false, 128]);
    expect(await tasks()).toHaveLength(0);
  });

  it('lanczos answer needs no measurement', async () => {
    const r = await api.json({ method: 'GET', url: `${URL}?width=2000&height=2000&scale=2` });
    expect([r.body.backend, r.body.calibrating]).toEqual(['lanczos', false]);
    expect(await api.db.selectFrom('taskqueue_queuedtask').select('id').execute()).toHaveLength(0);
  });

  it.each([
    ['', 'invalid_size'],
    ['width=x&height=5&scale=2', 'invalid_size'],
    ['width=0&height=5&scale=2', 'invalid_size'],
    ['width=5&height=5', 'invalid_size'],
    ['width=5&height=5&scale=2.0', 'invalid_size'],
    ['width=10&height=10&scale=7', 'unsupported_scale'],
    ['width=9000&height=9000&scale=2', 'output_too_large'],
  ])('errors: %s is %s', async (query, code) => {
    const r = await api.json({ method: 'GET', url: `${URL}?${query}` });
    expect([r.status, r.body.code]).toEqual([400, code]);
  });

  it("the messages: the size rule, the scale list, the estimate's own text", async () => {
    expect(
      (await api.json({ method: 'GET', url: `${URL}?width=0&height=1&scale=2` })).body.detail,
    ).toBe('width, height and scale are required whole numbers; the size is at least 1.');
    expect(
      (await api.json({ method: 'GET', url: `${URL}?width=1&height=1&scale=5` })).body.detail,
    ).toBe('scale must be one of [2, 3, 4].');
    expect(
      (await api.json({ method: 'GET', url: `${URL}?width=9000&height=9000&scale=2` })).body.detail,
    ).toBe('the output would be 18000 x 18000, past the 50 MP limit');
  });

  it('numbers take spaces, underscores and a sign; the last of a repeated parameter wins', async () => {
    const r = await api.json({
      method: 'GET',
      url: `${URL}?width=%201_024%20&height=%2B1024&scale=3&scale=4`,
    });
    expect([r.status, r.body.tiles]).toEqual([200, 64]);
  });

  it('needs a session', async () => {
    const r = await api.call({
      method: 'GET',
      url: `${URL}?width=10&height=10&scale=2`,
      session: false,
    });
    expect([401, 403]).toContain(r.statusCode);
  });
});

describe('the estimate without the upscale package', () => {
  beforeEach(async () => {
    api = await makeJobsApp({ api: { seed: false } });
  });
  afterEach(() => api.close());

  it('validates the request, then answers 503 until the estimate port is wired', async () => {
    expect(
      (await api.json({ method: 'GET', url: '/api/v1/jobs/estimate/?width=1' })).body.code,
    ).toBe('invalid_size');
    expect(
      (await api.json({ method: 'GET', url: '/api/v1/jobs/estimate/?width=1&height=1&scale=9' }))
        .body.code,
    ).toBe('unsupported_scale');
    expect(
      await api.json({ method: 'GET', url: '/api/v1/jobs/estimate/?width=1&height=1&scale=2' }),
    ).toEqual({
      status: 503,
      body: { detail: 'The upscale estimate is not available.' },
    });
  });
});

describe('parseUuid: the spellings of a UUID id', () => {
  const id = '0123456789abcdef0123456789abcdef';
  it.each([
    [id, id],
    [id.toUpperCase(), id],
    ['01234567-89ab-cdef-0123-456789abcdef', id],
    ['{01234567-89ab-cdef-0123-456789abcdef}', id],
    ['urn:uuid:01234567-89ab-cdef-0123-456789abcdef', id],
    ['0x23456789abcdef0123456789abcdef', '0023456789abcdef0123456789abcdef'],
    [1, '00000000000000000000000000000001'],
    [true, '00000000000000000000000000000001'],
  ])('%s', (value, expected) => {
    expect(parseUuid(value)).toBe(expected);
  });
  it.each([
    ['nope'],
    [id.slice(1)],
    [`${id}0`],
    [-1],
    [1.5],
    [null],
    [{}],
    [`-${id.slice(1)}`.replace('-0', '-1')],
  ])('refuses %s', (value) => {
    expect(parseUuid(value)).toBeNull();
  });
});
