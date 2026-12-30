// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Each option the UI shows reaches the job snapshot and the pipeline;
// invalid values are refused with a 400; removed choices are refused; hidden options (background) are dropped.
// A module's options: `option-parts.test.ts`.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import { rawHandle } from '@imageprep/db';
import { composePipeline } from '@imageprep/pixels';
import { createOptionRules, NOT_EXPOSED, OPTION_DEFAULTS, OPTION_FIELDS } from '../src/options.js';
import { dashed, insertImage, makeJobsApp, type TestApi } from './helpers.js';

let api: TestApi;
let image: string;
beforeAll(async () => {
  api = await makeJobsApp();
  image = dashed(await insertImage(api));
});
afterAll(async () => {
  await api.close();
});

type Body = Record<string, unknown>;

async function snapshotOf(jobId: string): Promise<Body> {
  const row = await api.db
    .selectFrom('processing_processingjob')
    .select('options_snapshot')
    .where('id', '=', jobId.replaceAll('-', ''))
    .executeTakeFirstOrThrow();
  return JSON.parse(row.options_snapshot) as Body;
}

/** POST an inline job with extra options; the response and the stored snapshot (null when refused). */
async function postJob(
  options: Body,
): Promise<{ status: number; body: Body; snapshot: Body | null }> {
  const r = await api.json<Body>({
    method: 'POST',
    url: '/api/v1/jobs/',
    payload: { image_ids: [image], output_format: 'jpeg', quality: 90, ...options },
  });
  return { ...r, snapshot: r.status === 201 ? await snapshotOf(r.body.id as string) : null };
}

let counter = 0;
const postPreset = (options: Body) =>
  api.json<Body>({
    method: 'POST',
    url: '/api/v1/presets/',
    payload: { name: `P ${(counter += 1)}`, ...options },
  });

const steps = (snapshot: Body) => composePipeline(snapshot).map((s) => s.name);

/** One case per option the UI shows, plus upscale and the crop ratio: (options, its step). */
const EXPOSED: [Body, string][] = [
  [
    { film_grain: true, film_grain_intensity: 40, film_grain_size: 2.0, film_grain_color: false },
    'film_grain',
  ],
  [{ red_eye_removal: true }, 'red_eye_removal'],
  [{ circle_crop: true, circle_crop_background: '#102030' }, 'circle_crop'],
  [
    { deconvolution_sharpen: true, deconvolution_sigma: 1.5, deconvolution_method: 'rl' },
    'deconvolution_sharpen',
  ],
  [{ content_dewarp: true, content_dewarp_strength: 70 }, 'content_dewarp'],
  [{ optimize_file_size: true, optimize_target_bytes: 200_000 }, 'format_conversion'],
  [{ upscale_scale: 2 }, 'upscale'],
  [{ crop_mode: 'aspect_ratio', crop_aspect_ratio: '16:9' }, 'crop'],
];

describe('inline job options', () => {
  it.each(EXPOSED)('option reaches snapshot and pipeline %j', async (options, step) => {
    const { status, snapshot } = await postJob(options);
    expect(status).toBe(201);
    expect(snapshot).toMatchObject(options);
    expect(steps(snapshot!)).toContain(step);
  });

  it('rotation fill and pad colors are kept', async () => {
    const { status, snapshot } = await postJob({
      rotation_angle: 10,
      rotation_fill_color: [1, 2, 3],
      aspect_ratio_pad: '1:1',
      aspect_ratio_pad_color: '#ff0000',
    });
    expect(status).toBe(201);
    expect(snapshot!.rotation_fill_color).toEqual([1, 2, 3]);
    expect(snapshot!.aspect_ratio_pad_color).toBe('#ff0000');
  });

  it.each([[[]], [[10, 20, 30]], [[10, 20, 30, 0]]])('valid colours accepted %j', async (fill) => {
    const colours = {
      rotation_fill_color: fill,
      aspect_ratio_pad_color: '#A0b1C2',
      border_color: '',
      watermark_color: '#ffffff',
    };
    const { status, snapshot } = await postJob(colours);
    expect(status).toBe(201);
    expect(snapshot!.rotation_fill_color).toEqual(fill);
    expect((await postPreset(colours)).status).toBe(201);
  });

  it('hidden background options are dropped', async () => {
    const { status, snapshot } = await postJob({
      background_removal: true,
      background_replacement: true,
    });
    expect(status).toBe(201);
    expect(snapshot).not.toHaveProperty('background_removal');
    expect(steps(snapshot!)).not.toContain('background_removal');
  });

  it('defaults fill new fields', async () => {
    const { snapshot } = await postJob({});
    expect(snapshot).toMatchObject({
      film_grain: false,
      film_grain_color: true,
      deconvolution_method: 'wiener',
      upscale_scale: null,
      crop_aspect_ratio: '',
    });
  });

  it.each([
    { resampling: 'area' },
    { crop_mode: 'center' },
    { crop_mode: 'manual' },
    { crop_mode: 'aspect_ratio' },
    { crop_mode: 'aspect_ratio', crop_aspect_ratio: '16x9' },
    { crop_mode: 'aspect_ratio', crop_aspect_ratio: '16:0' },
    { upscale_scale: 5 },
    { film_grain_intensity: 101 },
    { film_grain_size: 0.1 },
    { deconvolution_sigma: 11 },
    { deconvolution_method: 'lucy' },
    { content_dewarp_strength: -1 },
    { optimize_file_size: true },
    { optimize_file_size: true, optimize_target_bytes: 10 },
    { rotation_fill_color: [0, 0, 300] },
    { rotation_fill_color: [5] },
    { rotation_fill_color: 'red' },
    { rotation_fill_color: [1, 2, true] },
    { aspect_ratio_pad_color: 'red' },
    { aspect_ratio_pad_color: '#zzzzzz' },
    { border_color: '#12345' },
    { watermark_color: 'white' },
    { film_grain: 'sometimes' },
    { red_eye_removal: [1] },
    { color_profile: 'rec2020' },
    { color_profile: 'Display P3' },
  ] as Body[])('invalid values refused %j', async (options) => {
    const { status, snapshot } = await postJob(options);
    expect(status).toBe(400);
    expect(snapshot).toBeNull();
  });

  it("the refusals' messages", async () => {
    const message = async (options: Body) => (await postJob(options)).body;
    expect(await message({ crop_mode: 'aspect_ratio' })).toEqual({
      crop_aspect_ratio: ["Required when crop_mode is 'aspect_ratio'."],
    });
    expect(await message({ crop_mode: 'aspect_ratio', crop_aspect_ratio: '16x9' })).toEqual({
      crop_aspect_ratio: ["Aspect ratio must look like '16:9', got '16x9'."],
    });
    expect(await message({ crop_mode: 'aspect_ratio', crop_aspect_ratio: '16:0' })).toEqual({
      crop_aspect_ratio: ["Aspect ratio parts must be positive, got '16:0'."],
    });
    expect(await message({ upscale_scale: 5 })).toEqual({
      upscale_scale: ['"5" is not a valid choice.'],
    });
    expect(await message({ film_grain_size: 6 })).toEqual({
      film_grain_size: ['Ensure this value is less than or equal to 5.'],
    });
    expect(await message({ optimize_file_size: true })).toEqual({
      optimize_target_bytes: ['Required when optimize_file_size is on.'],
    });
    expect(await message({ rotation_fill_color: [5] })).toEqual({
      rotation_fill_color: [
        'rotation_fill_color must be [] or 3 (RGB) or 4 (RGBA) integers 0-255.',
      ],
    });
    expect(await message({ border_color: '#12345' })).toEqual({
      border_color: ['Use a hex colour like #ff8800.'],
    });
    expect(await message({ color_profile: 'rec2020' })).toEqual({
      color_profile: ['color_profile must be blank or one of srgb, display_p3, adobe_rgb.'],
    });
  });

  it('a field validator does not change the value: a blank colour list is stored as sent (what validators return is ignored)', async () => {
    const { status, snapshot } = await postJob({
      rotation_fill_color: '',
      watermark_color: ' #FFFFFF ',
    });
    expect(status).toBe(201);
    expect(snapshot!.rotation_fill_color).toBe('');
    expect(snapshot!.watermark_color).toBe('#FFFFFF');
  });
});

describe('preset options', () => {
  it.each(EXPOSED)('preset stores option and job freezes it %j', async (options, step) => {
    const response = await postPreset(options);
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject(options);
    const job = await api.json<Body>({
      method: 'POST',
      url: '/api/v1/jobs/',
      payload: { preset_id: response.body.id, image_ids: [image] },
    });
    expect(job.status).toBe(201);
    expect(steps(await snapshotOf(job.body.id as string))).toContain(step);
  });

  it.each([
    { crop_mode: 'center' },
    { crop_mode: 'aspect_ratio' },
    { upscale_scale: 7 },
    { deconvolution_method: '' },
    { optimize_file_size: true },
    { film_grain_intensity: -5 },
    { rotation_fill_color: [5] },
    { rotation_fill_color: { r: 1 } },
    { aspect_ratio_pad_color: '#zzzzzz' },
    { border_color: 'red' },
    { watermark_color: '#fff' },
    { color_profile: 'prophoto' },
  ] as Body[])('preset refuses invalid values %j', async (options) => {
    expect((await postPreset(options)).status).toBe(400);
  });

  it('the preset refusals that differ from the job create: upscale_scale and deconvolution_method messages', async () => {
    expect((await postPreset({ upscale_scale: 7 })).body).toEqual({
      upscale_scale: ['upscale_scale must be 2, 3 or 4.'],
    });
    expect((await postPreset({ deconvolution_method: '' })).body).toEqual({
      deconvolution_method: ["deconvolution_method must be 'wiener' or 'rl'."],
    });
    expect((await postPreset({ film_grain_size: 6 })).body).toEqual({
      film_grain_size: ['Ensure this value is less than or equal to 5.0.'],
    });
  });

  it('patch checks against stored values', async () => {
    const id = (await postPreset({ crop_mode: 'aspect_ratio', crop_aspect_ratio: '4:5' })).body.id;
    const clearRatio = await api.json({
      method: 'PATCH',
      url: `/api/v1/presets/${id}/`,
      payload: { crop_aspect_ratio: '' },
    });
    expect(clearRatio.status).toBe(400);
    const toNone = await api.json({
      method: 'PATCH',
      url: `/api/v1/presets/${id}/`,
      payload: { crop_mode: 'none', crop_aspect_ratio: '' },
    });
    expect(toNone.status).toBe(200);
  });
});

/** Fields of a preset that are not processing options: they describe the preset itself. */
const NON_OPTION_FIELDS = [
  'id',
  'organization',
  'name',
  'is_system',
  'category',
  'platform',
  'created_at',
  'updated_at',
];

const rules = createOptionRules();

it('every preset field is exposed or listed', () => {
  const columns = (
    rawHandle(api.db as unknown as Kysely<never>)
      .prepare('pragma table_info(processing_processingpreset)')
      .all() as { name: string }[]
  ).map((c) => (c.name === 'organization_id' ? 'organization' : c.name));
  const exposed = new Set([...NON_OPTION_FIELDS, ...rules.presetFields.map((f) => f.name)]);
  expect(columns.filter((c) => !exposed.has(c)).sort()).toEqual([...NOT_EXPOSED].sort());
  for (const name of exposed) expect(columns).toContain(name);
});

it('inline jobs accept the same options as presets', () => {
  const presetOptions = rules.presetFields
    .map((f) => f.name)
    .filter((n) => !NON_OPTION_FIELDS.includes(n));
  const jobOptions = rules.jobFields
    .map((f) => f.name)
    .filter((n) => !['preset_id', 'image_ids', 'batch_id'].includes(n));
  expect(new Set(jobOptions)).toEqual(new Set(presetOptions));
  expect(new Set(OPTION_FIELDS)).toEqual(new Set(presetOptions));
  expect(new Set(Object.keys(OPTION_DEFAULTS))).toEqual(new Set(presetOptions));
});
