// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// /presets/: list, create, update and delete, and the bodies of the `presets` trace's steps. A module's options:
// `option-parts.test.ts`.
import { afterEach, describe, expect, it } from 'vitest';
import { OPTION_FIELDS } from '../src/options.js';
import { presetDefaults } from '../src/platform-presets.js';
import { dashed, dbTime, hex, makeJobsApp, otherOrg, type TestApi } from './helpers.js';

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

/** A system preset and a custom preset. */
async function fixtures(a: TestApi) {
  const system = await insertPreset(a, {
    name: 'System Default',
    is_system: 1,
    organization_id: null,
    output_format: 'jpeg',
    quality: 85,
  });
  const custom = await insertPreset(a, {
    name: 'Custom Preset',
    output_format: 'webp',
    quality: 90,
    target_width: 1080,
    target_height: 1080,
  });
  return { system, custom };
}

type Summary = Record<string, unknown>;

describe('the preset list', () => {
  it('list includes system presets', async () => {
    api = await makeJobsApp();
    await fixtures(api);
    const r = await api.json<Summary[]>({ method: 'GET', url: '/api/v1/presets/' });
    expect(r.status).toBe(200);
    expect(r.body.map((p) => p.name)).toContain('System Default');
  });

  it('list includes custom presets', async () => {
    api = await makeJobsApp();
    await fixtures(api);
    const r = await api.json<Summary[]>({ method: 'GET', url: '/api/v1/presets/' });
    expect(r.body.map((p) => p.name)).toContain('Custom Preset');
  });

  it('list carries the quality', async () => {
    api = await makeJobsApp();
    await fixtures(api);
    const r = await api.json<Summary[]>({ method: 'GET', url: '/api/v1/presets/' });
    expect(r.body.find((p) => p.name === 'Custom Preset')!.quality).toBe(90);
  });

  it('is not paginated, lists system presets first then by name, and leaves other organizations out', async () => {
    api = await makeJobsApp();
    await fixtures(api);
    const other = await otherOrg(api.db);
    await insertPreset(api, { name: 'Theirs', organization_id: other });
    await insertPreset(api, { name: 'A mine', output_format: 'png' });
    const r = await api.json<Summary[]>({ method: 'GET', url: '/api/v1/presets/' });
    expect(Array.isArray(r.body)).toBe(true);
    const names = r.body.map((p) => p.name);
    expect(names).not.toContain('Theirs');
    const own = r.body.filter((p) => !p.is_system).map((p) => p.name);
    expect(own).toEqual(['A mine', 'Custom Preset']);
    const firstOwn = r.body.findIndex((p) => !p.is_system);
    expect(r.body.slice(firstOwn).every((p) => !p.is_system)).toBe(true);
    // the list summary's fields, in response order
    expect(Object.keys(r.body[0]!)).toEqual([
      'id',
      'name',
      'is_system',
      'category',
      'platform',
      'output_format',
      'quality',
      'target_width',
      'target_height',
      'resize_mode',
      'circle_crop',
      'created_at',
    ]);
  });

  it('holds the option sets only, unless ?category= asks for a platform category or all', async () => {
    api = await makeJobsApp({ api: { seed: false } });
    await fixtures(api);
    await insertPreset(api, {
      name: 'Banner',
      is_system: 1,
      organization_id: null,
      category: 'banner',
      platform: 'youtube',
    });
    const names = async (q: string) =>
      (await api.json<Summary[]>({ method: 'GET', url: `/api/v1/presets/${q}` })).body.map(
        (p) => p.name,
      );
    expect(await names('')).toEqual(['System Default', 'Custom Preset']);
    expect(await names('?category=banner')).toEqual(['Banner']);
    expect(await names('?category=all')).toEqual(['Banner', 'System Default', 'Custom Preset']);
    expect(await names('?category=nothing')).toEqual([]);
  });

  it('needs a session and the organization', async () => {
    api = await makeJobsApp();
    expect(
      (await api.call({ method: 'GET', url: '/api/v1/presets/', session: false })).statusCode,
    ).toBe(401);
    expect((await api.call({ method: 'GET', url: '/api/v1/presets/', org: null })).statusCode).toBe(
      403,
    );
    expect((await api.call({ method: 'GET', url: '/api/v1/presets/', org: '99' })).statusCode).toBe(
      403,
    );
  });
});

describe('creating a preset', () => {
  it('create custom preset', async () => {
    api = await makeJobsApp();
    const r = await api.json({
      method: 'POST',
      url: '/api/v1/presets/',
      payload: { name: 'New Preset', output_format: 'png', quality: 95 },
    });
    expect(r.status).toBe(201);
    expect(r.body.name).toBe('New Preset');
    expect(r.body.is_system).toBe(false);
    expect(r.body.organization).toBe(1);
  });

  it('answers every field, in response order, with the defaults (the trace: create a preset)', async () => {
    api = await makeJobsApp();
    const r = await api.json({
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
    expect(r.status).toBe(201);
    expect(Object.keys(r.body)).toEqual([
      'id',
      'organization',
      'name',
      'is_system',
      'category',
      'platform',
      ...OPTION_FIELDS,
      'created_at',
      'updated_at',
    ]);
    expect(r.body).toMatchObject({
      name: 'Blog 800',
      output_format: 'webp',
      target_width: 800,
      is_system: false,
      category: '',
      platform: '',
      rotation_fill_color: [],
      quality_min_ssim: 0.65,
      quality_min_psnr: 20,
      watermark_color: '#ffffff',
      deconvolution_method: 'wiener',
      film_grain_color: true,
      rotation_expand: true,
    });
    // read-only fields in a body are ignored
    const ro = await api.json({
      method: 'POST',
      url: '/api/v1/presets/',
      payload: { name: 'RO', is_system: true, category: 'banner', organization: 2, id: 'x' },
    });
    expect(ro.status).toBe(201);
    expect(ro.body).toMatchObject({ is_system: false, category: '', organization: 1 });
  });

  it('takes a duplicate name and refuses an out-of-range option (the trace steps)', async () => {
    api = await makeJobsApp();
    const make = (payload: Record<string, unknown>) =>
      api.json({ method: 'POST', url: '/api/v1/presets/', payload });
    expect((await make({ name: 'Blog 800', output_format: 'webp', quality: 80 })).status).toBe(201);
    expect((await make({ name: 'Blog 800', output_format: 'webp', quality: 80 })).status).toBe(201);
    const bad = await make({ name: 'Bad', output_format: 'webp', quality: 80, target_width: 0 });
    expect(bad).toEqual({
      status: 400,
      body: { target_width: ['Ensure this value is greater than or equal to 1.'] },
    });
  });

  it('collects every field error in field order, and values are coerced', async () => {
    api = await makeJobsApp();
    const r = await api.json({
      method: 'POST',
      url: '/api/v1/presets/',
      payload: {
        quality: 'x',
        output_format: 'jpg',
        auto_orient: 'maybe',
        brightness: 'bright',
        dpi: 2.5,
        watermark_text: 'w'.repeat(201),
      },
    });
    expect(r.status).toBe(400);
    expect(Object.keys(r.body)).toEqual([
      'name',
      'output_format',
      'quality',
      'auto_orient',
      'brightness',
      'watermark_text',
      'dpi',
    ]);
    expect(r.body).toEqual({
      name: ['This field is required.'],
      output_format: ['"jpg" is not a valid choice.'],
      quality: ['A valid integer is required.'],
      auto_orient: ['Must be a valid boolean.'],
      brightness: ['A valid number is required.'],
      watermark_text: ['Ensure this field has no more than 200 characters.'],
      dpi: ['A valid integer is required.'],
    });
    const coerced = await api.json({
      method: 'POST',
      url: '/api/v1/presets/',
      payload: {
        name: '  Spaced  ',
        quality: '77',
        dpi: 300.0,
        auto_orient: 'yes',
        flip_horizontal: 1,
        brightness: ' 12.5 ',
        watermark_text: 42,
      },
    });
    expect(coerced.status).toBe(201);
    expect(coerced.body).toMatchObject({
      name: 'Spaced',
      quality: 77,
      dpi: 300,
      auto_orient: true,
      flip_horizontal: true,
      brightness: 12.5,
      watermark_text: '42',
    });
  });

  it('refuses a NUL in the name', async () => {
    api = await makeJobsApp();
    const nul = await api.json({
      method: 'POST',
      url: '/api/v1/presets/',
      payload: { name: 'a\0b' },
    });
    expect(nul).toEqual({ status: 400, body: { name: ['Null characters are not allowed.'] } });
    const list = await api.json({
      method: 'POST',
      url: '/api/v1/presets/',
      payload: '[1]',
      headers: { 'content-type': 'application/json' },
    });
    expect(list).toEqual({
      status: 400,
      body: { non_field_errors: ['Invalid data. Expected a dictionary, but got list.'] },
    });
    const blank = await api.json({
      method: 'POST',
      url: '/api/v1/presets/',
      payload: { name: '   ' },
    });
    expect(blank.body).toEqual({ name: ['This field may not be blank.'] });
  });

  it('quality: 0 passes the field (a PositiveSmallIntegerField) and fails validate_quality; -1 fails the field', async () => {
    api = await makeJobsApp();
    const post = (quality: unknown) =>
      api.json({ method: 'POST', url: '/api/v1/presets/', payload: { name: 'Q', quality } });
    expect((await post(0)).body).toEqual({ quality: ['Quality must be between 1 and 100.'] });
    expect((await post(101)).body).toEqual({ quality: ['Quality must be between 1 and 100.'] });
    expect((await post(-1)).body).toEqual({
      quality: ['Ensure this value is greater than or equal to 0.'],
    });
  });
});

describe('updating a preset', () => {
  it('update custom preset', async () => {
    api = await makeJobsApp();
    const { custom } = await fixtures(api);
    const r = await api.json({
      method: 'PATCH',
      url: `/api/v1/presets/${dashed(custom)}/`,
      payload: { quality: 75 },
    });
    expect(r.status).toBe(200);
    const row = await api.db
      .selectFrom('processing_processingpreset')
      .select(['quality', 'target_width'])
      .where('id', '=', custom)
      .executeTakeFirstOrThrow();
    expect(row).toEqual({ quality: 75, target_width: 1080 });
  });

  it('cannot modify system preset', async () => {
    api = await makeJobsApp();
    const { system } = await fixtures(api);
    const r = await api.json({
      method: 'PATCH',
      url: `/api/v1/presets/${dashed(system)}/`,
      payload: { quality: 50 },
    });
    expect(r).toEqual({ status: 403, body: { detail: 'System presets are read-only.' } });
  });

  it('cannot delete system preset', async () => {
    api = await makeJobsApp();
    const { system } = await fixtures(api);
    const r = await api.call({ method: 'DELETE', url: `/api/v1/presets/${dashed(system)}/` });
    expect(r.statusCode).toBe(403);
  });

  it('rename the preset (the trace step): PATCH answers the whole preset', async () => {
    api = await makeJobsApp();
    const created = await api.json({
      method: 'POST',
      url: '/api/v1/presets/',
      payload: { name: 'Blog 800', output_format: 'webp', quality: 80, target_width: 800 },
    });
    const r = await api.json({
      method: 'PATCH',
      url: `/api/v1/presets/${created.body.id}/`,
      payload: { name: 'Blog 900', target_width: 900 },
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ name: 'Blog 900', target_width: 900, output_format: 'webp' });
  });

  it('PUT needs the name (not a partial update) and keeps what it leaves out', async () => {
    api = await makeJobsApp();
    const { custom } = await fixtures(api);
    const missing = await api.json({
      method: 'PUT',
      url: `/api/v1/presets/${dashed(custom)}/`,
      payload: { quality: 60 },
    });
    expect(missing).toEqual({ status: 400, body: { name: ['This field is required.'] } });
    const put = await api.json({
      method: 'PUT',
      url: `/api/v1/presets/${dashed(custom)}/`,
      payload: { name: 'Renamed', quality: 60 },
    });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ name: 'Renamed', quality: 60, output_format: 'webp' });
  });

  it('a preset of another organization, an unknown id and a malformed id are not found', async () => {
    api = await makeJobsApp();
    const other = await otherOrg(api.db);
    const theirs = await insertPreset(api, { name: 'Theirs', organization_id: other });
    const get = (id: string) => api.json({ method: 'GET', url: `/api/v1/presets/${id}/` });
    expect(await get(dashed(theirs))).toEqual({
      status: 404,
      body: { detail: 'No ProcessingPreset matches the given query.' },
    });
    expect((await get(dashed(hex()))).status).toBe(404);
    expect(await get('not-a-uuid')).toEqual({ status: 404, body: { detail: 'Not found.' } });
    // a system preset is anyone's to read, by id, whatever its category
    const banner = await insertPreset(api, {
      name: 'Banner',
      is_system: 1,
      organization_id: null,
      category: 'banner',
    });
    expect((await get(dashed(banner))).body).toMatchObject({ name: 'Banner', category: 'banner' });
  });
});

describe('preset edge cases', () => {
  it('no organization is a 403 before any query (requireOrg)', async () => {
    // requireOrg refuses before the route could see a request without an organization.
    api = await makeJobsApp();
    await fixtures(api);
    const r = await api.json({ method: 'GET', url: '/api/v1/presets/', org: null });
    expect(r).toEqual({
      status: 403,
      body: { detail: 'You must be a member of this organization.' },
    });
  });

  it('put system preset returns 403', async () => {
    api = await makeJobsApp();
    const { system } = await fixtures(api);
    const r = await api.json<{ detail: string }>({
      method: 'PUT',
      url: `/api/v1/presets/${dashed(system)}/`,
      payload: { name: 'Cannot Change', output_format: 'jpeg', quality: 95 },
    });
    expect(r.status).toBe(403);
    expect(r.body.detail.toLowerCase()).toContain('system presets');
  });

  it('deleting a system preset returns 403', async () => {
    api = await makeJobsApp();
    const { system } = await fixtures(api);
    const r = await api.json<{ detail: string }>({
      method: 'DELETE',
      url: `/api/v1/presets/${dashed(system)}/`,
    });
    expect(r).toEqual({ status: 403, body: { detail: 'System presets cannot be deleted.' } });
  });

  it('a custom preset is deleted', async () => {
    api = await makeJobsApp();
    const { custom } = await fixtures(api);
    const r = await api.call({ method: 'DELETE', url: `/api/v1/presets/${dashed(custom)}/` });
    expect(r.statusCode).toBe(204);
    expect(r.body).toBe('');
    const left = await api.db
      .selectFrom('processing_processingpreset')
      .select('id')
      .where('id', '=', custom)
      .execute();
    expect(left).toEqual([]);
  });

  it('deleting a preset keeps its jobs and their snapshot (preset is SET_NULL)', async () => {
    api = await makeJobsApp();
    const { custom } = await fixtures(api);
    const jobId = hex();
    await api.db
      .insertInto('processing_processingjob')
      .values({
        id: jobId,
        name: '',
        options_snapshot: '{"preset_name": "Custom Preset"}',
        status: 'completed',
        total_images: 0,
        completed_images: 0,
        failed_images: 0,
        error_summary: '[]',
        started_at: null,
        completed_at: null,
        created_at: dbTime(),
        batch_id: null,
        created_by_id: 1,
        organization_id: 1,
        preset_id: custom,
      })
      .execute();
    const r = await api.call({ method: 'DELETE', url: `/api/v1/presets/${dashed(custom)}/` });
    expect(r.statusCode).toBe(204);
    const job = await api.db
      .selectFrom('processing_processingjob')
      .select(['preset_id', 'options_snapshot'])
      .where('id', '=', jobId)
      .executeTakeFirstOrThrow();
    expect(job).toEqual({ preset_id: null, options_snapshot: '{"preset_name": "Custom Preset"}' });
  });
});
