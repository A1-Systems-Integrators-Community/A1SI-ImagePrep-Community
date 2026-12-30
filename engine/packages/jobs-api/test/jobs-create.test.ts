// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// POST /jobs/: creating a job, and the bodies of the `jobs` and `presets` traces' create and refusal steps.
import { afterEach, describe, expect, it } from 'vitest';
import { OPTION_FIELDS } from '../src/options.js';
import { presetDefaults } from '../src/platform-presets.js';
import {
  dashed,
  dbTime,
  hex,
  insertImage,
  makeJobsApp,
  otherOrg,
  type TestApi,
} from './helpers.js';

let api: TestApi;
afterEach(async () => {
  await api?.close();
});

async function insertPreset(
  a: TestApi,
  fields: Record<string, unknown> & { name: string },
): Promise<string> {
  const id = hex();
  await a.db
    .insertInto('processing_processingpreset')
    .values({
      ...presetDefaults(dbTime()),
      is_system: 0,
      organization_id: 1,
      ...fields,
      id,
    } as never)
    .execute();
  return id;
}

/** A custom preset of the organization. */
const customPreset = (a: TestApi) =>
  insertPreset(a, {
    name: 'Custom Preset',
    output_format: 'webp',
    quality: 90,
    target_width: 1080,
    target_height: 1080,
  });

async function insertBatch(a: TestApi, images: string[], org = 1): Promise<string> {
  const id = hex();
  const at = dbTime();
  await a.db
    .insertInto('batches_batch')
    .values({
      id,
      name: 'Job Batch',
      description: '',
      image_count: images.length,
      created_at: at,
      updated_at: at,
      created_by_id: org === 1 ? 1 : null,
      organization_id: org,
    })
    .execute();
  for (const [order, image] of images.entries()) {
    await a.db
      .insertInto('batches_batchimage')
      .values({ order, added_at: at, batch_id: id, image_id: image })
      .execute();
  }
  return id;
}

const queued = (a: TestApi) =>
  a.db.selectFrom('taskqueue_queuedtask').select(['name', 'queue', 'args']).execute();
const jobCount = async (a: TestApi) =>
  (await a.db.selectFrom('processing_processingjob').select('id').execute()).length;
const post = (payload: unknown) =>
  api.json({ method: 'POST', url: '/api/v1/jobs/', payload: payload as never });

describe('POST /jobs/', () => {
  it('creating a job: 201 pending, and process_batch queued with the job and the organization', async () => {
    api = await makeJobsApp();
    const preset = await customPreset(api);
    const image = await insertImage(api);
    const r = await post({ preset_id: dashed(preset), image_ids: [dashed(image)] });
    expect(r.status).toBe(201);
    expect(r.body.status).toBe('pending');
    expect(await queued(api)).toEqual([
      { name: 'processing.process_batch', queue: 'quick', args: JSON.stringify([r.body.id, '1']) },
    ]);
  });

  it('create job rejects image from another org', async () => {
    api = await makeJobsApp();
    const preset = await customPreset(api);
    const own = await insertImage(api);
    const foreign = await insertImage(api, { org: await otherOrg(api.db) });
    const r = await post({ preset_id: dashed(preset), image_ids: [dashed(own), dashed(foreign)] });
    expect(r).toEqual({ status: 400, body: { image_ids: ['One or more images not found.'] } });
    expect(await jobCount(api)).toBe(0);
    expect(await queued(api)).toEqual([]);
  });

  it('create job rejects unknown image id', async () => {
    api = await makeJobsApp();
    const preset = await customPreset(api);
    const r = await post({ preset_id: dashed(preset), image_ids: [dashed(hex())] });
    expect(r.status).toBe(400);
    expect(r.body).toHaveProperty('image_ids');
    expect(await queued(api)).toEqual([]);
  });

  it('create job accepts repeated own image id', async () => {
    api = await makeJobsApp();
    const preset = await customPreset(api);
    const image = await insertImage(api);
    const r = await post({ preset_id: dashed(preset), image_ids: [dashed(image), dashed(image)] });
    expect(r.status).toBe(201);
    expect((r.body.options_snapshot as Record<string, unknown>).image_ids).toEqual([
      dashed(image),
      dashed(image),
    ]);
  });

  it('create job with batch', async () => {
    api = await makeJobsApp();
    const preset = await customPreset(api);
    const batch = await insertBatch(api, [await insertImage(api)]);
    const r = await post({ preset_id: dashed(preset), batch_id: dashed(batch) });
    expect(r.status).toBe(201);
    expect(r.body.batch).toBe(dashed(batch));
    expect(r.body.options_snapshot).not.toHaveProperty('image_ids');
  });

  it('create job without images or batch returns 400', async () => {
    api = await makeJobsApp();
    const preset = await customPreset(api);
    expect((await post({ preset_id: dashed(preset) })).status).toBe(400);
  });

  it('create job with nonexistent preset returns 400', async () => {
    api = await makeJobsApp();
    const image = await insertImage(api);
    const r = await post({ preset_id: dashed(hex()), image_ids: [dashed(image)] });
    expect(r).toEqual({ status: 400, body: { preset_id: ['Preset not found.'] } });
  });

  it('a deleted image of the organization still counts as found', async () => {
    api = await makeJobsApp();
    const deleted = await insertImage(api, { isDeleted: true });
    const r = await post({ image_ids: [dashed(deleted)], output_format: 'png', quality: 90 });
    expect(r.status).toBe(201);
  });

  it("a batch of another organization is 'Batch not found.'", async () => {
    api = await makeJobsApp();
    const other = await otherOrg(api.db);
    const batch = await insertBatch(api, [], other);
    const r = await post({ batch_id: dashed(batch), output_format: 'png', quality: 90 });
    expect(r).toEqual({ status: 400, body: { batch_id: ['Batch not found.'] } });
  });
});

describe('the trace steps', () => {
  it('flip: start answers the whole job with the inline snapshot (every option, the defaults filled in)', async () => {
    api = await makeJobsApp();
    const image = await insertImage(api);
    const r = await post({
      image_ids: [dashed(image)],
      output_format: 'png',
      quality: 90,
      flip_horizontal: true,
    });
    expect(r.status).toBe(201);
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
    const snapshot = r.body.options_snapshot as Record<string, unknown>;
    expect(Object.keys(snapshot)).toEqual([
      'preset_id',
      'preset_name',
      ...OPTION_FIELDS,
      'image_ids',
    ]);
    expect(snapshot).toMatchObject({
      preset_id: null,
      preset_name: 'Custom (inline)',
      output_format: 'png',
      quality: 90,
      flip_horizontal: true,
      crop_mode: 'none',
      resize_mode: 'fit',
      // the declared field's default (None), not 0.65: the inline snapshot keeps it
      quality_min_ssim: null,
      quality_min_psnr: null,
      rotation_fill_color: [],
    });
    expect(r.body).toMatchObject({
      name: '',
      organization: 1,
      created_by: 1,
      batch: null,
      preset: null,
      preset_name: null,
      status: 'pending',
      progress_percent: 0,
      stage: '',
      image_progress: 0,
      image_eta_seconds: null,
      error_summary: [],
      started_at: null,
      completed_at: null,
    });
  });

  it('a job from the preset freezes the preset (presets trace)', async () => {
    api = await makeJobsApp();
    const created = await api.json({
      method: 'POST',
      url: '/api/v1/presets/',
      payload: {
        name: 'Blog 800',
        output_format: 'webp',
        quality: 80,
        target_width: 800,
        resize_mode: 'fit',
      },
    });
    await api.json({
      method: 'PATCH',
      url: `/api/v1/presets/${created.body.id}/`,
      payload: { name: 'Blog 900', target_width: 900 },
    });
    const image = await insertImage(api);
    const r = await post({ image_ids: [dashed(image)], preset_id: created.body.id });
    expect(r.status).toBe(201);
    expect(r.body.preset_name).toBe('Blog 900');
    const snapshot = r.body.options_snapshot as Record<string, unknown>;
    expect(snapshot).toMatchObject({
      preset_id: created.body.id,
      preset_name: 'Blog 900',
      target_width: 900,
      output_format: 'webp',
    });
    expect(Object.keys(snapshot)).toEqual([
      'preset_id',
      'preset_name',
      ...OPTION_FIELDS,
      'image_ids',
    ]);
  });

  it('the refusals: an invalid option, an unknown format, neither images nor a batch, an unknown image', async () => {
    api = await makeJobsApp();
    const image = dashed(await insertImage(api));
    expect(
      await post({ image_ids: [image], output_format: 'png', quality: 90, target_width: -5 }),
    ).toEqual({
      status: 400,
      body: { target_width: ['Ensure this value is greater than or equal to 1.'] },
    });
    expect(await post({ image_ids: [image], output_format: 'tiff', quality: 90 })).toEqual({
      status: 400,
      body: { output_format: ['"tiff" is not a valid choice.'] },
    });
    expect(await post({ output_format: 'png', quality: 90 })).toEqual({
      status: 400,
      body: { non_field_errors: ["Either 'image_ids' or 'batch_id' must be provided."] },
    });
    expect(
      await post({
        image_ids: ['00000000-0000-4000-8000-000000000000'],
        output_format: 'png',
        quality: 90,
      }),
    ).toEqual({ status: 400, body: { image_ids: ['One or more images not found.'] } });
  });

  it('image_ids is a list of UUIDs, and a body that is not an object', async () => {
    api = await makeJobsApp();
    expect(await post({ image_ids: 'abc', output_format: 'png', quality: 90 })).toEqual({
      status: 400,
      body: { image_ids: ['Expected a list of items but got type "str".'] },
    });
    expect(await post({ image_ids: ['nope', null], output_format: 'png', quality: 90 })).toEqual({
      status: 400,
      body: { image_ids: { '0': ['Must be a valid UUID.'], '1': ['This field may not be null.'] } },
    });
    const list = await api.json({
      method: 'POST',
      url: '/api/v1/jobs/',
      payload: '[]',
      headers: { 'content-type': 'application/json' },
    });
    expect(list.body).toEqual({
      non_field_errors: ['Invalid data. Expected a dictionary, but got list.'],
    });
  });

  it('needs a session and the organization', async () => {
    api = await makeJobsApp();
    expect(
      (await api.call({ method: 'POST', url: '/api/v1/jobs/', session: false, payload: {} }))
        .statusCode,
    ).toBe(401);
    expect(
      (await api.call({ method: 'POST', url: '/api/v1/jobs/', org: null, payload: {} })).statusCode,
    ).toBe(403);
  });
});
