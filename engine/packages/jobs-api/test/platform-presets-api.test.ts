// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Seeded platform presets through /presets/ and POST /jobs/: the snapshot a job freezes, and what the pipeline makes of
// it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tx } from '@imageprep/db';
import { uuidOut } from '@imageprep/library-api';
import {
  composePipeline,
  createRng,
  makeRaster,
  runPipeline,
  type Raster,
} from '@imageprep/pixels';
import sharp from 'sharp';
import { PLATFORM_PRESETS, seedPlatformPresets } from '../src/platform-presets.js';
import { dbTime, insertImage, makeJobsApp, type TestApi } from './helpers.js';
import { insertPreset } from './jobs-routes-helpers.js';

let api: TestApi;
const seed = () => tx(api.db, (trx) => seedPlatformPresets(trx, dbTime()));
const presetId = async (name: string) =>
  uuidOut(
    (
      await api.db
        .selectFrom('processing_processingpreset')
        .select('id')
        .where('name', '=', name)
        .where('is_system', '=', 1)
        .executeTakeFirstOrThrow()
    ).id,
  );
const snapshotOf = async (jobId: string) =>
  JSON.parse(
    (
      await api.db
        .selectFrom('processing_processingjob')
        .select('options_snapshot')
        .where('id', '=', jobId.replaceAll('-', ''))
        .executeTakeFirstOrThrow()
    ).options_snapshot,
  ) as Record<string, unknown>;

/** The frozen options run through the real pipeline, as the job's worker would. */
async function process(raster: Raster, snapshot: Record<string, unknown>) {
  const result = await runPipeline(raster, composePipeline(snapshot), {
    signal: new AbortController().signal,
    log: () => {},
    seedKey: 'seed',
    organizationId: '1',
    sourceUpright: true,
    rng: createRng('seed'),
  });
  return result.encoded!;
}

const flat = (width: number, height: number) =>
  makeRaster(width, height, 3, 'srgb', new Uint8Array(width * height * 3).fill(140));

describe('platform presets through /presets/ and /jobs/', () => {
  beforeEach(async () => {
    api = await makeJobsApp({ api: { seed: false } });
  });
  afterEach(() => api.close());

  it('the preset list keeps platform presets apart', async () => {
    await seed();
    await insertPreset(api, { name: 'Option set', isSystem: true, org: null });
    const listed = await api.json<{ name: string }[]>({ method: 'GET', url: '/api/v1/presets/' });
    expect(listed.body.map((p) => p.name)).toEqual(['Option set']);
    const icons = await api.json<{ name: string; category: string }[]>({
      method: 'GET',
      url: '/api/v1/presets/?category=app_icon',
    });
    expect(new Set(icons.body.map((p) => p.name))).toEqual(
      new Set(PLATFORM_PRESETS.filter((e) => e.category === 'app_icon').map((e) => e.name)),
    );
    expect(icons.body.every((p) => p.category === 'app_icon')).toBe(true);
    const everything = await api.json<unknown[]>({
      method: 'GET',
      url: '/api/v1/presets/?category=all',
    });
    expect(everything.body).toHaveLength(PLATFORM_PRESETS.length + 1);
  });

  it('a platform preset is read only', async () => {
    await seed();
    const id = await presetId('Hashnode Cover');
    const detail = await api.json({ method: 'GET', url: `/api/v1/presets/${id}/` });
    expect(detail.status).toBe(200);
    expect([detail.body.category, detail.body.platform]).toEqual(['blog', 'hashnode']);
    const patched = await api.call({
      method: 'PATCH',
      url: `/api/v1/presets/${id}/`,
      payload: { target_width: 10 },
    });
    expect(patched.statusCode).toBe(403);
  });

  it('category and platform are not writable on a custom preset', async () => {
    const r = await api.json({
      method: 'POST',
      url: '/api/v1/presets/',
      payload: { name: 'Mine', category: 'app_icon', platform: 'ios', circle_crop: true },
    });
    expect(r.status).toBe(201);
    const row = await api.db
      .selectFrom('processing_processingpreset')
      .selectAll()
      .where('id', '=', String(r.body.id).replaceAll('-', ''))
      .executeTakeFirstOrThrow();
    expect([row.category, row.platform, row.circle_crop]).toEqual(['', '', 1]);
  });

  it.each(['white', '#12345', '#zzzzzz'])('a bad background is refused: %s', async (value) => {
    const r = await api.call({
      method: 'POST',
      url: '/api/v1/presets/',
      payload: { name: 'Bad', circle_crop_background: value },
    });
    expect(r.statusCode).toBe(400);
  });

  it('the preset list serves them by category', async () => {
    await seed();
    const listed = await api.json<
      { target_width: number; target_height: null; resize_mode: string }[]
    >({
      method: 'GET',
      url: '/api/v1/presets/?category=responsive',
    });
    expect(listed.body.map((p) => p.target_width).sort((a, b) => a - b)).toEqual([
      320, 640, 768, 1024, 1280, 1536, 1920,
    ]);
    expect(listed.body.every((p) => p.target_height === null && p.resize_mode === 'fit_down')).toBe(
      true,
    );
  });

  it('a job from a platform preset makes the circle', async () => {
    await seed();
    const image = await insertImage(api);
    const r = await api.json({
      method: 'POST',
      url: '/api/v1/jobs/',
      payload: { image_ids: [uuidOut(image)], preset_id: await presetId('Twitter/X Profile') },
    });
    expect(r.status).toBe(201);
    const snapshot = await snapshotOf(String(r.body.id));
    expect(snapshot.circle_crop).toBe(true);
    expect([snapshot.target_width, snapshot.target_height, snapshot.resize_mode]).toEqual([
      400,
      400,
      'fill',
    ]);

    const noise = new Uint8Array(900 * 600 * 3).map((_, i) => (i * 7 + (i >> 5)) & 255);
    const out = await process(makeRaster(900, 600, 3, 'srgb', noise), snapshot);
    const { data, info } = await sharp(out.bytes).raw().toBuffer({ resolveWithObject: true });
    expect([out.contentType, info.width, info.height, info.channels]).toEqual([
      'image/png',
      400,
      400,
      4,
    ]);
    expect([data[3], data[(200 * 400 + 200) * 4 + 3]]).toEqual([0, 255]);
    expect(out.bytes.length).toBeLessThan(2 * 1024 * 1024);
  });

  it.each([
    ['Responsive 1280w', [3000, 2000], [1280, 853]], // wider: shrunk to exactly the breakpoint
    ['Responsive 1280w', [9000, 1000], [1280, 142]],
    ['Responsive 1920w', [900, 600], [900, 600]], // narrower: never enlarged
    ['Responsive 1920w', [1080, 6000], [1080, 6000]], // enlarged it would be 1920x10667, refused
  ] as const)(
    'a job from a breakpoint shrinks but never enlarges: %s from %j',
    async (name, [width, height], expected) => {
      await seed();
      const image = await insertImage(api);
      const r = await api.json({
        method: 'POST',
        url: '/api/v1/jobs/',
        payload: { image_ids: [uuidOut(image)], preset_id: await presetId(name) },
      });
      expect(r.status).toBe(201);
      const snapshot = await snapshotOf(String(r.body.id));
      expect([snapshot.target_width, snapshot.target_height, snapshot.resize_mode]).toEqual([
        Number(name.slice('Responsive '.length, -1)),
        null,
        'fit_down',
      ]);
      const out = await process(flat(width, height), snapshot);
      const meta = await sharp(out.bytes).metadata();
      expect([out.contentType, meta.width, meta.height]).toEqual(['image/webp', ...expected]);
    },
  );

  it('an inline job may ask for fit down', async () => {
    const image = await insertImage(api);
    const r = await api.json({
      method: 'POST',
      url: '/api/v1/jobs/',
      payload: {
        image_ids: [uuidOut(image)],
        output_format: 'webp',
        quality: 85,
        target_width: 1920,
        resize_mode: 'fit_down',
      },
    });
    expect(r.status).toBe(201);
    expect((await snapshotOf(String(r.body.id))).resize_mode).toBe('fit_down');
  });
});
