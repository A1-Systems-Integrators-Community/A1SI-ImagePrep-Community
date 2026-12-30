// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The platform size presets: the catalogue against the sizes below, the seed, the API and a width-only
// preset's download name. The circle crop's tests are `pixels`' (`circle-crop.test.ts`), the jobs made from presets are
// `platform-presets-api.test.ts`, and the task's history row is `tasks`' (`image-jobs.test.ts`).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tx } from '@imageprep/db';
import { outputName, uuidOut } from '@imageprep/library-api';
import { WIDTH_ONLY_NAMES as LIBRARY_WIDTH_ONLY } from '@imageprep/library-api';
import {
  CATEGORIES,
  entry,
  LOSSY_FORMATS,
  MB,
  PLATFORM_PRESETS,
  presetFields,
  presetDefaults,
  ratio,
  seedPlatformPresets,
  WIDTH_ONLY_NAMES,
  type PlatformPreset,
} from '../src/platform-presets.js';
import { dbTime, makeJobsApp, type TestApi } from './helpers.js';
import { insertJob, insertPreset, jobRow } from './jobs-routes-helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BY_NAME = new Map(PLATFORM_PRESETS.map((e) => [e.name, e]));

// The app's own list (docs/reference/processing.md, "Platform size presets"): [width, height, upload limit in MB or null, circle crop]
const SPEC_SIZES: Record<string, [number, number, number | null, boolean]> = {
  'LinkedIn Profile': [400, 400, 8, false],
  'Twitter/X Profile': [400, 400, 2, true],
  'GitHub Profile': [460, 460, null, false],
  'YouTube Profile': [800, 800, null, false],
  'Facebook Profile': [320, 320, null, false],
  'Instagram Profile': [320, 320, null, true],
  'BlueSky Profile': [1000, 1000, 1, false],
  'Mastodon Profile': [400, 400, 2, false],
  'LinkedIn Cover (Personal)': [1584, 396, 8, false],
  'LinkedIn Cover (Company)': [1128, 191, null, false],
  'Twitter/X Header': [1500, 500, 5, false],
  'YouTube Banner': [2048, 1152, 6, false],
  'Facebook Cover': [820, 312, null, false],
  'Facebook Cover (Mobile)': [820, 462, null, false],
  'Reddit Profile Banner': [1280, 384, null, false],
  'Reddit Subreddit Banner': [4000, 192, null, false],
  'GitHub Social Preview': [1280, 640, null, false],
  'Web Profile Photo 400': [400, 400, null, false],
  'Web Avatar 200': [200, 200, null, false],
  'Web Avatar 150': [150, 150, null, false],
  'Web Avatar 96': [96, 96, null, false],
};

const NAMES_BEFORE = [
  'LinkedIn Profile', 'Twitter/X Profile', 'GitHub Profile', 'YouTube Profile', 'Facebook Profile',
  'Instagram Profile', 'BlueSky Profile', 'Mastodon Profile', 'Instagram Post', 'Instagram Story',
  'Instagram Landscape', 'Facebook Post', 'Twitter Post', 'LinkedIn Post', 'YouTube Thumbnail', 'TikTok Post',
  'Pinterest Pin', 'LinkedIn Cover (Personal)', 'LinkedIn Cover (Company)', 'Twitter/X Header', 'YouTube Banner',
  'Facebook Cover', 'Reddit Profile Banner', 'Reddit Subreddit Banner', 'GitHub Social Preview',
]; // prettier-ignore

const BREAKPOINTS = [320, 640, 768, 1024, 1280, 1536, 1920];

describe('the catalogue', () => {
  it('names are unique and the stable ones are present', () => {
    const names = PLATFORM_PRESETS.map((e) => e.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of NAMES_BEFORE) expect(names).toContain(name);
    expect(names).toHaveLength(71);
  });

  it.each(Object.entries(SPEC_SIZES))('spec sizes limits and circle crops: %s', (name, spec) => {
    const [width, height, limitMb, circle] = spec;
    const e = BY_NAME.get(name)!;
    expect([e.width, e.height]).toEqual([width, height]);
    expect(e.max_file_bytes).toBe(limitMb ? limitMb * MB : null);
    expect(e.circle_crop).toBe(circle);
  });

  it('every new category is present', () => {
    expect(new Set(PLATFORM_PRESETS.map((e) => e.category))).toEqual(new Set(CATEGORIES));
  });

  it.each(PLATFORM_PRESETS.map((e) => [e.name, e] as const))('entry is valid: %s', (_name, e) => {
    expect(CATEGORIES).toContain(e.category);
    expect(e.platform).toMatch(/^[a-z_]+$/);
    expect(e.width >= 1 && e.width <= 8192).toBe(true);
    if (e.height === null) {
      expect([e.resize_mode, e.aspect_ratio, e.circle_crop]).toEqual(['fit_down', null, false]);
      expect(WIDTH_ONLY_NAMES.has(e.name)).toBe(true);
    } else {
      expect(e.height >= 1 && e.height <= 8192).toBe(true);
      expect(e.aspect_ratio).toMatch(/^\d+(\.\d+)?:\d+$/);
      expect(e.resize_mode).toBe('fill');
      expect(WIDTH_ONLY_NAMES.has(e.name)).toBe(false);
    }
    expect(['png', ...LOSSY_FORMATS]).toContain(e.output_format);
    expect(e.source).toBeTruthy();
    if (e.circle_crop) expect(['png', 'webp', 'avif']).toContain(e.output_format);
  });

  it.each(PLATFORM_PRESETS.filter((e) => e.max_file_bytes).map((e) => [e.name, e] as const))(
    'every upload limit is met: %s',
    (_name, e) => {
      const fields = presetFields(e);
      if ((LOSSY_FORMATS as readonly string[]).includes(e.output_format)) {
        expect(fields.optimize_file_size).toBe(1);
        expect(fields.optimize_target_bytes).toBe(e.max_file_bytes);
      } else {
        expect(fields.optimize_file_size).toBe(0);
        expect(e.width * e.height! * 4 + 64 * 1024).toBeLessThan(e.max_file_bytes!);
      }
    },
  );

  it('every preset field is a known column', () => {
    const columns = Object.keys(presetDefaults('x'));
    for (const key of Object.keys(presetFields(PLATFORM_PRESETS[0]!)))
      expect(columns).toContain(key);
  });

  it("library-api's width-only names are this list's", () => {
    expect([...LIBRARY_WIDTH_ONLY].sort()).toEqual([...WIDTH_ONLY_NAMES].sort());
  });

  it("_ratio's labels: small reduced ratios, else the width per unit of height", () => {
    expect([ratio(400, 400), ratio(1280, 720), ratio(1500, 500), ratio(1000, 1500)]).toEqual([
      '1:1',
      '16:9',
      '3:1',
      '2:3',
    ]);
    expect([ratio(1200, 600), ratio(1456, 1048), ratio(1000, 420), ratio(1290, 2796)]).toEqual([
      '2:1',
      '1.39:1',
      '2.38:1',
      '0.46:1',
    ]);
  });

  it('every entry equals the recorded one (the presets trace)', () => {
    const trace = JSON.parse(
      readFileSync(path.join(here, '../../../conformance/traces/presets.json'), 'utf8'),
    ) as { steps: { name: string; response: { body: { value: PlatformPreset[] } } }[] };
    const recorded = trace.steps.find((s) => s.name === 'platform presets')!.response.body.value;
    const mine = [...PLATFORM_PRESETS].sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    expect(mine).toEqual(recorded);
    expect(JSON.stringify(mine)).toBe(JSON.stringify(recorded));
  });
});

describe('width-only presets (the catalogue)', () => {
  it('the breakpoints', () => {
    const entries = PLATFORM_PRESETS.filter((e) => e.category === 'responsive');
    expect(entries.map((e) => e.width)).toEqual(BREAKPOINTS);
    expect(entries.map((e) => e.name)).toEqual(BREAKPOINTS.map((w) => `Responsive ${w}w`));
    for (const e of entries) {
      expect([e.platform, e.height, e.aspect_ratio]).toEqual(['web', null, null]);
      expect([e.resize_mode, e.output_format, e.quality]).toEqual(['fit_down', 'webp', 85]);
      expect([e.circle_crop, e.max_file_bytes]).toEqual([false, null]);
    }
  });

  it.each([
    ['fill', {}],
    ['fit, which enlarges', { resize_mode: 'fit' }],
    ['circle crop', { resize_mode: 'fit_down', circle_crop: true }],
    ['a ratio label', { resize_mode: 'fit_down', aspect_ratio: '16:9' }],
  ])('a width only entry is only fitted: %s', (_id, options) => {
    expect(() =>
      entry('Wide', 'responsive', 'web', 1000, null, { source: 's', ...options }),
    ).toThrow(/width-only entry/);
  });
});

let api: TestApi;
const preset = (name: string) =>
  api.db
    .selectFrom('processing_processingpreset')
    .selectAll()
    .where('name', '=', name)
    .where('is_system', '=', 1)
    .executeTakeFirstOrThrow();
const seed = (entries?: readonly PlatformPreset[]) =>
  tx(api.db, (trx) => seedPlatformPresets(trx, dbTime(), entries));
const platformCount = async () =>
  (
    await api.db
      .selectFrom('processing_processingpreset')
      .select('id')
      .where('is_system', '=', 1)
      .where('category', '!=', '')
      .execute()
  ).length;

describe('the seed', () => {
  beforeEach(async () => {
    api = await makeJobsApp({ api: { seed: false } });
  });
  afterEach(() => api.close());

  it('seeding twice creates once and updates after', async () => {
    expect(await seed()).toEqual({ created: PLATFORM_PRESETS.length, updated: 0, deleted: 0 });
    expect(await seed()).toEqual({ created: 0, updated: PLATFORM_PRESETS.length, deleted: 0 });
    expect(await platformCount()).toBe(PLATFORM_PRESETS.length);
  });

  it('a corrected size reaches the row', async () => {
    await seed();
    await seed(
      PLATFORM_PRESETS.map((e) => (e.name === 'LinkedIn Profile' ? { ...e, width: 401 } : e)),
    );
    expect((await preset('LinkedIn Profile')).target_width).toBe(401);
  });

  it("an organization's preset with a system name is left alone", async () => {
    const mine = await insertPreset(api, { name: 'LinkedIn Profile' });
    await api.db
      .updateTable('processing_processingpreset')
      .set({ target_width: 10 })
      .where('id', '=', mine)
      .execute();
    await seed();
    const row = await api.db
      .selectFrom('processing_processingpreset')
      .selectAll()
      .where('id', '=', mine)
      .executeTakeFirstOrThrow();
    expect([row.target_width, row.category, row.is_system]).toEqual([10, '', 0]);
    const both = await api.db
      .selectFrom('processing_processingpreset')
      .select('id')
      .where('name', '=', 'LinkedIn Profile')
      .execute();
    expect(both).toHaveLength(2);
  });

  it('a platform preset dropped from the list is deleted', async () => {
    await seed();
    const gone = await preset('Pinterest Pin');
    const job = await insertJob(api, { presetId: gone.id, snapshot: { a: 1 } });
    const optionSet = await insertPreset(api, {
      name: 'Web Optimized (JPEG)',
      isSystem: true,
      org: null,
    });
    const kept = PLATFORM_PRESETS.filter((e) => e.name !== 'Pinterest Pin');
    expect(await seed(kept)).toEqual({ created: 0, updated: kept.length, deleted: 1 });
    expect(
      await api.db
        .selectFrom('processing_processingpreset')
        .select('id')
        .where('id', '=', gone.id)
        .executeTakeFirst(),
    ).toBeUndefined();
    const row = (await jobRow(api, job))!;
    expect([row.preset_id, JSON.parse(row.options_snapshot)]).toEqual([null, { a: 1 }]);
    expect(
      await api.db
        .selectFrom('processing_processingpreset')
        .select('id')
        .where('id', '=', optionSet)
        .executeTakeFirst(),
    ).toBeDefined();
  });

  it('a seeded preset holds the entry', async () => {
    await seed();
    const row = await preset('BlueSky Profile');
    expect([row.category, row.platform, row.target_width, row.target_height]).toEqual([
      'profile',
      'bluesky',
      1000,
      1000,
    ]);
    expect([row.resize_mode, row.output_format]).toEqual(['fill', 'jpeg']);
    expect([row.optimize_file_size, row.optimize_target_bytes]).toEqual([1, 1 * MB]);
    expect((await preset('Instagram Profile')).circle_crop).toBe(1);
  });

  it('the seeded preset has no height', async () => {
    await seed();
    const row = await preset('Responsive 1280w');
    expect([row.category, row.platform, row.target_width, row.target_height]).toEqual([
      'responsive',
      'web',
      1280,
      null,
    ]);
    expect([row.resize_mode, row.output_format, row.quality, row.optimize_file_size]).toEqual([
      'fit_down',
      'webp',
      85,
      0,
    ]);
  });
});

describe('GET /platform-presets/', () => {
  beforeEach(async () => {
    api = await makeJobsApp({ api: { seed: false } });
  });
  afterEach(() => api.close());

  it('platform presets carry their preset_id', async () => {
    const before = await api.json<{ preset_id: string | null }[]>({
      method: 'GET',
      url: '/api/v1/platform-presets/',
    });
    expect(before.status).toBe(200);
    expect(before.body).toHaveLength(PLATFORM_PRESETS.length);
    expect(before.body.every((p) => p.preset_id === null)).toBe(true);
    await seed();
    const after = await api.json<
      { name: string; preset_id: string; circle_crop: boolean; max_file_bytes: number }[]
    >({ method: 'GET', url: '/api/v1/platform-presets/' });
    const twitter = after.body.find((p) => p.name === 'Twitter/X Profile')!;
    expect(twitter.preset_id).toBe(uuidOut((await preset('Twitter/X Profile')).id));
    expect([twitter.circle_crop, twitter.max_file_bytes]).toEqual([true, 2 * MB]);
  });

  it('the platform presets endpoint serves a null height', async () => {
    await seed();
    const served = await api.json<Record<string, unknown>[]>({
      method: 'GET',
      url: '/api/v1/platform-presets/',
    });
    expect(served.body.find((p) => p.name === 'Responsive 1280w')).toEqual({
      name: 'Responsive 1280w',
      category: 'responsive',
      platform: 'web',
      width: 1280,
      height: null,
      aspect_ratio: null,
      resize_mode: 'fit_down',
      output_format: 'webp',
      quality: 85,
      circle_crop: false,
      max_file_bytes: null,
      notes:
        "srcset 1280w; the height follows the source's aspect ratio; a narrower source isn't enlarged",
      source: BY_NAME.get('Responsive 1280w')!.source,
      preset_id: uuidOut((await preset('Responsive 1280w')).id),
    });
  });

  it('needs a session only: no organization header is needed', async () => {
    expect(
      (await api.call({ method: 'GET', url: '/api/v1/platform-presets/', org: null })).statusCode,
    ).toBe(200);
    expect(
      (await api.call({ method: 'GET', url: '/api/v1/platform-presets/', session: false }))
        .statusCode,
    ).toBe(401);
  });

  it("an organization's own preset with a platform name does not lend its id", async () => {
    await insertPreset(api, { name: 'LinkedIn Profile' });
    const served = await api.json<{ name: string; preset_id: string | null }[]>({
      method: 'GET',
      url: '/api/v1/platform-presets/',
    });
    expect(served.body.find((p) => p.name === 'LinkedIn Profile')!.preset_id).toBeNull();
  });
});

describe('width-only presets (the download name)', () => {
  it('its download name carries the computed height', () => {
    const image = {
      pk: '00000000-0000-0000-0000-000000000001',
      filename: 'photo.jpg',
      file: '1/a/photo.jpg',
    };
    const output = { preset_label: 'Responsive 1280w', width: 1280, height: 853, format: 'webp' };
    expect(outputName(image, output)).toBe('photo_Responsive 1280w_1280x853.webp');
  });
});
