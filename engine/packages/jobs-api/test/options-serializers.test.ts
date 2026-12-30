// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Option validation: the preset's quality, the progress percentages, the new job's cross-field and id checks, and the
// snapshots it freezes, through the rules (`createOptionRules`) or the endpoint.
import { afterEach, describe, expect, it } from 'vitest';
import { FieldErrors } from '@imageprep/http';
import { jobJson, jobNames, progressPercent, batchRunJson, type JobRow } from '../src/job-json.js';
import { createOptionRules } from '../src/options.js';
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

const ORG = { id: 1, name: 'Org', slug: 'org', role: 'owner' as const };
const { snapshotFromInline, validateJobCreate, validatePreset } = createOptionRules();

async function errorOf(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof FieldErrors) return error.body;
    throw error;
  }
  throw new Error('no validation error');
}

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

const job = (fields: Partial<JobRow>): JobRow => ({
  id: hex(),
  name: '',
  options_snapshot: '{"image_ids": []}',
  status: 'pending',
  total_images: 0,
  completed_images: 0,
  failed_images: 0,
  error_summary: '[]',
  started_at: null,
  completed_at: null,
  created_at: dbTime(),
  stage: '',
  image_progress: 0,
  image_eta_seconds: null,
  batch_id: null,
  created_by_id: 1,
  organization_id: 1,
  preset_id: null,
  ...fields,
});

describe('preset field validators', () => {
  it('a quality too low is refused', async () => {
    expect(await errorOf(validatePreset({ name: 'q', quality: 0 }))).toEqual({
      quality: ['Quality must be between 1 and 100.'],
    });
  });

  it('a quality too high is refused', async () => {
    expect(await errorOf(validatePreset({ name: 'q', quality: 101 }))).toHaveProperty('quality');
  });

  it('validate quality within range', async () => {
    expect((await validatePreset({ name: 'q', quality: 50 })).quality).toBe(50);
  });
});

describe('progress percent edge cases', () => {
  it('zero total returns zero', () => {
    expect(progressPercent(job({ total_images: 0 }))).toBe(0);
  });

  it('terminal status returns 100', () => {
    for (const status of ['completed', 'failed', 'partial']) {
      expect(
        progressPercent(job({ status, total_images: 5, completed_images: 3, failed_images: 1 })),
      ).toBe(100);
    }
  });

  it('in progress returns partial', () => {
    expect(
      progressPercent(
        job({ status: 'running', total_images: 10, completed_images: 5, failed_images: 2 }),
      ),
    ).toBe(70);
  });

  it('the progress of a batch run', async () => {
    api = await makeJobsApp();
    const row = job({ status: 'completed', total_images: 4, completed_images: 4 });
    expect(batchRunJson(row, await jobNames(api.db, [row]), 4).progress_percent).toBe(100);
  });
});

describe('new job validation', () => {
  it('missing image_ids and batch_id are refused', async () => {
    api = await makeJobsApp();
    const errors = await errorOf(
      validateJobCreate(api.db, ORG, { output_format: 'jpeg', quality: 90 }),
    );
    expect(String(errors.non_field_errors)).toMatch(/image_ids|batch_id/);
  });

  it('both image_ids and batch_id are refused', async () => {
    api = await makeJobsApp();
    const image = await insertImage(api);
    const batch = hex();
    await api.db
      .insertInto('batches_batch')
      .values({
        id: batch,
        name: 'b',
        description: '',
        image_count: 0,
        created_at: dbTime(),
        updated_at: dbTime(),
        created_by_id: 1,
        organization_id: 1,
      })
      .execute();
    const errors = await errorOf(
      validateJobCreate(api.db, ORG, {
        image_ids: [dashed(image)],
        batch_id: dashed(batch),
        output_format: 'jpeg',
        quality: 90,
      }),
    );
    expect(errors).toEqual({
      non_field_errors: ["Provide either 'image_ids' or 'batch_id', not both."],
    });
  });

  it('no preset and no format or quality is refused', async () => {
    api = await makeJobsApp();
    const image = await insertImage(api);
    const errors = await errorOf(validateJobCreate(api.db, ORG, { image_ids: [dashed(image)] }));
    expect(errors).toEqual({
      non_field_errors: [
        "When 'preset_id' is not provided, 'output_format' and 'quality' are required.",
      ],
    });
  });
});

describe('preset_id validation', () => {
  it('a null preset_id is not looked up', async () => {
    api = await makeJobsApp();
    const image = await insertImage(api);
    const create = await validateJobCreate(api.db, ORG, {
      preset_id: null,
      image_ids: [dashed(image)],
      output_format: 'png',
      quality: 80,
    });
    expect(create.presetId).toBeNull();
    expect(create.snapshot.preset_name).toBe('Custom (inline)');
  });

  it('an unknown preset is refused', async () => {
    api = await makeJobsApp();
    const image = await insertImage(api);
    expect(
      await errorOf(
        validateJobCreate(api.db, ORG, {
          preset_id: dashed(hex()),
          image_ids: [dashed(image)],
        }),
      ),
    ).toEqual({ preset_id: ['Preset not found.'] });
  });

  it('other org custom preset denied', async () => {
    api = await makeJobsApp();
    const image = await insertImage(api);
    const preset = await insertPreset(api, {
      name: 'other-preset',
      organization_id: await otherOrg(api.db),
    });
    expect(
      await errorOf(
        validateJobCreate(api.db, ORG, {
          preset_id: dashed(preset),
          image_ids: [dashed(image)],
        }),
      ),
    ).toEqual({ preset_id: ['Preset not found.'] });
  });

  it('system preset accessible to any org', async () => {
    api = await makeJobsApp();
    const image = await insertImage(api);
    const preset = await insertPreset(api, {
      name: 'system-preset',
      is_system: 1,
      organization_id: null,
    });
    const create = await validateJobCreate(api.db, ORG, {
      preset_id: dashed(preset),
      image_ids: [dashed(image)],
    });
    expect(create.presetId).toBe(preset);
  });
});

describe('batch_id validation', () => {
  it('a null batch_id is not looked up', async () => {
    api = await makeJobsApp();
    const image = await insertImage(api);
    const create = await validateJobCreate(api.db, ORG, {
      batch_id: null,
      image_ids: [dashed(image)],
      output_format: 'png',
      quality: 80,
    });
    expect(create.batchId).toBeNull();
  });

  it('an unknown batch is refused', async () => {
    api = await makeJobsApp();
    expect(
      await errorOf(
        validateJobCreate(api.db, ORG, {
          batch_id: dashed(hex()),
          output_format: 'png',
          quality: 80,
        }),
      ),
    ).toEqual({ batch_id: ['Batch not found.'] });
  });
});

describe('the snapshot of inline options', () => {
  it('snapshot contains all option fields with defaults', () => {
    const snapshot = snapshotFromInline({ output_format: 'png', quality: 88 });
    expect(snapshot.output_format).toBe('png');
    expect(snapshot.quality).toBe(88);
    for (const key of ['film_grain', 'watermark_text', 'resize_mode', 'target_width']) {
      expect(snapshot).toHaveProperty(key);
    }
    expect(snapshot.preset_id).toBeNull();
    expect(snapshot.preset_name).toBe('Custom (inline)');
    // without a declared default the field's default stands in (quality_min_ssim 0.65 here)
    expect(snapshot.quality_min_ssim).toBe(0.65);
  });
});

describe('creating from inline options', () => {
  it('create inline snapshot path', async () => {
    api = await makeJobsApp();
    const image = await insertImage(api);
    const r = await api.json<{ id: string; options_snapshot: Record<string, unknown> }>({
      method: 'POST',
      url: '/api/v1/jobs/',
      payload: { image_ids: [dashed(image)], output_format: 'jpeg', quality: 92 },
    });
    expect(r.status).toBe(201);
    const row = await api.db
      .selectFrom('processing_processingjob')
      .select('options_snapshot')
      .executeTakeFirstOrThrow();
    const snapshot = JSON.parse(row.options_snapshot) as Record<string, unknown>;
    expect(snapshot).toMatchObject({
      preset_id: null,
      preset_name: 'Custom (inline)',
      output_format: 'jpeg',
      quality: 92,
      image_ids: [dashed(image)],
    });
  });
});

describe('creating from a preset', () => {
  it('create with preset uses preset snapshot', async () => {
    api = await makeJobsApp();
    const image = await insertImage(api);
    const preset = await insertPreset(api, {
      name: 'my-preset',
      output_format: 'webp',
      quality: 85,
      film_grain: 1,
      deskew: 1,
    });
    const r = await api.json<{ options_snapshot: Record<string, unknown> }>({
      method: 'POST',
      url: '/api/v1/jobs/',
      payload: { preset_id: dashed(preset), image_ids: [dashed(image)] },
    });
    expect(r.status).toBe(201);
    expect(r.body.options_snapshot).toMatchObject({
      preset_id: dashed(preset),
      preset_name: 'my-preset',
      output_format: 'webp',
      quality: 85,
      film_grain: true,
      deskew: true,
    });
  });
});

describe('job progress', () => {
  it('in progress percent', async () => {
    api = await makeJobsApp();
    const row = job({ status: 'running', total_images: 8, completed_images: 4, failed_images: 2 });
    expect(jobJson(row, await jobNames(api.db, [row])).progress_percent).toBe(75);
  });
});
