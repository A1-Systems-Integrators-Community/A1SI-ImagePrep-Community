// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Presets and inline jobs refuse the same values: each goes to both endpoints.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOptionRules, OPTION_RANGES, OUTPUT_FORMATS } from '../src/options.js';
import { dashed, insertImage, makeJobsApp, type TestApi } from './helpers.js';

const CASES: [string, unknown[], unknown[]][] = [
  ['output_format', ['jpg', 'JPEG', 'tiff', '', null], ['jpeg', 'png', 'webp', 'avif']],
  ['target_width', [0, -1, 8193], [1, 8192, null]],
  ['target_height', [0, 8193], [1, 8192, null]],
  ['rotation_angle', [-360.5, 361, 720], [-360, 0, 45.5, 360, null]],
  ['border_width', [-1, 501], [0, 500, null]],
  ['dpi', [0, 4801, 10_000], [1, 2400, 4800, null]],
];
const REFUSED = CASES.flatMap(([field, refused]) => refused.map((v) => [field, v] as const));
const ACCEPTED = CASES.flatMap(([field, , accepted]) => accepted.map((v) => [field, v] as const));

let api: TestApi;
let image: string;
beforeAll(async () => {
  api = await makeJobsApp();
  image = dashed(await insertImage(api));
});
afterAll(async () => {
  await api.close();
});

async function both(field: string, value: unknown) {
  const preset = await api.json({
    method: 'POST',
    url: '/api/v1/presets/',
    payload: { name: `Parity ${field}`, [field]: value },
  });
  const job = await api.json({
    method: 'POST',
    url: '/api/v1/jobs/',
    payload: { image_ids: [image], output_format: 'jpeg', quality: 85, [field]: value },
  });
  return { preset, job };
}

describe('both APIs refuse', () => {
  it.each(REFUSED)('%s=%j', async (field, value) => {
    const { preset, job } = await both(field, value);
    expect([preset.status, job.status]).toEqual([400, 400]);
    expect(preset.body).toHaveProperty(field);
    expect(job.body).toHaveProperty(field);
    // the same message from both
    expect(preset.body[field]).toEqual(job.body[field]);
  });
});

describe('both APIs accept', () => {
  it.each(ACCEPTED)('%s=%j', async (field, value) => {
    const { preset, job } = await both(field, value);
    expect([preset.status, job.status]).toEqual([201, 201]);
    expect(preset.body[field]).toEqual(value);
  });
});

describe('presets and jobs declare one rule', () => {
  const { presetFields, jobFields } = createOptionRules();
  it.each(['output_format', ...Object.keys(OPTION_RANGES)])('%s', (field) => {
    const preset = presetFields.find((f) => f.name === field)!;
    const job = jobFields.find((f) => f.name === field)!;
    expect(job.kind).toEqual(preset.kind);
    if (field === 'output_format') {
      expect(preset.kind).toEqual({ type: 'choice', choices: OUTPUT_FORMATS });
    } else {
      const kind = preset.kind as { min: { value: number }; max: { value: number } };
      expect([kind.min.value, kind.max.value]).toEqual(OPTION_RANGES[field]);
    }
  });
});

it('the ranges are the ones decided', () => {
  expect(OPTION_RANGES).toEqual({
    target_width: [1, 8192],
    target_height: [1, 8192],
    rotation_angle: [-360, 360],
    border_width: [0, 500],
    dpi: [1, 4800],
  });
});
