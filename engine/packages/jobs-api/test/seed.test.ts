// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Seeding: the system presets, all of them values the preset API accepts, and a failure
// that keeps nothing. Registering the routes seeds them.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PLATFORM_PRESETS, seedPlatformPresets } from '../src/platform-presets.js';
import { SYSTEM_PRESETS, seedPresets, seedSeams, type SystemPreset } from '../src/seed.js';
import { dashed, dbTime, hex, insertImage, makeJobsApp, type TestApi } from './helpers.js';
import { presetDefaults } from '../src/platform-presets.js';

// The option bounds (`OPTION_RANGES`) and formats
const RANGES: Record<string, [number, number]> = {
  target_width: [1, 8192],
  target_height: [1, 8192],
  rotation_angle: [-360, 360],
  border_width: [0, 500],
  dpi: [1, 4800],
};
const FORMATS = ['jpeg', 'png', 'webp', 'avif'];

/** An option set as a module may offer it. */
const OFFERED: SystemPreset = {
  name: 'Offered',
  deskew: 1,
  watermark_text: 'x',
  output_format: 'png',
  quality: 100,
};

let api: TestApi;
const count = async () =>
  (await api.db.selectFrom('processing_processingpreset').select('id').execute()).length;

describe('seeding the presets', () => {
  beforeEach(async () => {
    api = await makeJobsApp({ api: { seed: false } });
  });
  afterEach(async () => {
    seedSeams.platform = seedPlatformPresets;
    seedSeams.entries = PLATFORM_PRESETS;
    await api.close();
  });

  it('a second run creates nothing', async () => {
    const first = await seedPresets(api.db, new Date());
    expect(first.created).toBe(SYSTEM_PRESETS.length);
    expect(first.platform).toEqual({ created: PLATFORM_PRESETS.length, updated: 0, deleted: 0 });
    const total = await count();
    expect(total).toBe(SYSTEM_PRESETS.length + PLATFORM_PRESETS.length);
    const second = await seedPresets(api.db, new Date());
    expect(second.created).toBe(0);
    expect(await count()).toBe(total);
  });

  it('every seeded preset holds values the api accepts', async () => {
    await seedPresets(api.db, new Date());
    const rows = await api.db
      .selectFrom('processing_processingpreset')
      .selectAll()
      .where('is_system', '=', 1)
      .execute();
    for (const row of rows) {
      expect(FORMATS).toContain(row.output_format);
      for (const [name, [low, high]] of Object.entries(RANGES)) {
        const value = (row as unknown as Record<string, number | null>)[name];
        if (value !== null && value !== undefined)
          expect(value >= low && value <= high, `${row.name} ${name}`).toBe(true);
      }
    }
  });

  it('a failure is raised and nothing is kept', async () => {
    seedSeams.platform = async () => {
      throw new Error('boom');
    };
    await expect(seedPresets(api.db, new Date())).rejects.toThrow('boom');
    expect(await count()).toBe(0);
  });

  it('an option set that exists is left as it is, whatever it holds now', async () => {
    await seedPresets(api.db, new Date());
    await api.db
      .updateTable('processing_processingpreset')
      .set({ quality: 50 })
      .where('name', '=', 'PNG Lossless')
      .execute();
    await seedPresets(api.db, new Date());
    const row = await api.db
      .selectFrom('processing_processingpreset')
      .selectAll()
      .where('name', '=', 'PNG Lossless')
      .executeTakeFirstOrThrow();
    expect(row.quality).toBe(50);
  });

  it('an option set of a module holds its switches and the defaults otherwise, before the engine’s', async () => {
    const first = await seedPresets(api.db, new Date(), [OFFERED]);
    expect([first.created, first.removed]).toEqual([SYSTEM_PRESETS.length + 1, 0]);
    const row = await api.db
      .selectFrom('processing_processingpreset')
      .selectAll()
      .where('name', '=', OFFERED.name)
      .executeTakeFirstOrThrow();
    expect([
      row.is_system,
      row.organization_id,
      row.category,
      row.output_format,
      row.quality,
    ]).toEqual([1, null, '', 'png', 100]);
    expect([row.deskew, row.film_grain, row.watermark_text]).toEqual([1, 0, 'x']);
    expect([row.resize_mode, row.rotation_expand, row.quality_min_ssim]).toEqual(['fit', 1, 0.65]);
  });

  it('one that nothing offers any more is removed, and the jobs it ran lose the link only', async () => {
    await seedPresets(api.db, new Date(), [OFFERED]);
    const offered = await api.db
      .selectFrom('processing_processingpreset')
      .select('id')
      .where('name', '=', OFFERED.name)
      .executeTakeFirstOrThrow();
    const image = await insertImage(api);
    const jobId = hex();
    await api.db
      .insertInto('processing_processingjob')
      .values({
        id: jobId,
        name: 'old',
        options_snapshot: JSON.stringify({ deskew: true, image_ids: [dashed(image)] }),
        status: 'completed',
        total_images: 1,
        completed_images: 1,
        failed_images: 0,
        error_summary: '[]',
        started_at: null,
        completed_at: null,
        created_at: dbTime(),
        batch_id: null,
        created_by_id: null,
        organization_id: 1,
        preset_id: offered.id,
      })
      .execute();
    // an organization's own preset is never touched, whatever it is called
    const own = hex();
    await api.db
      .insertInto('processing_processingpreset')
      .values({
        ...presetDefaults(dbTime()),
        id: own,
        name: OFFERED.name,
        is_system: 0,
        organization_id: 1,
      } as never)
      .execute();
    const second = await seedPresets(api.db, new Date());
    expect([second.created, second.removed]).toEqual([0, 1]);
    const named = await api.db
      .selectFrom('processing_processingpreset')
      .select('id')
      .where('name', '=', OFFERED.name)
      .execute();
    expect(named).toEqual([{ id: own }]);
    const kept = await api.db
      .selectFrom('processing_processingjob')
      .select(['preset_id', 'options_snapshot'])
      .where('id', '=', jobId)
      .executeTakeFirstOrThrow();
    expect(kept.preset_id).toBeNull();
    expect(JSON.parse(kept.options_snapshot as string).deskew).toBe(true);
  });

  it('registering the routes seeds them, the ones the modules offer too', async () => {
    const seeded = await makeJobsApp({ api: { systemPresets: [OFFERED] } });
    try {
      const rows = await seeded.db.selectFrom('processing_processingpreset').select('id').execute();
      expect(rows).toHaveLength(1 + SYSTEM_PRESETS.length + PLATFORM_PRESETS.length);
    } finally {
      await seeded.close();
    }
  });
});
