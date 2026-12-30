// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The tests that run the pipeline on a job's options (the API tests are `jobs-api`'s `options-exposed.test.ts`, a whole
// 16:9 job is `compose-process.test.ts`). Here, since only the sidecar depends on both the snapshot's defaults
// (`jobs-api`) and the worker's step bodies (`tasks`).
import { OPTION_DEFAULTS } from '@imageprep/jobs-api';
import {
  composePipeline,
  configureSharp,
  createRng,
  makeRaster,
  runPipeline,
  type PipelineContext,
} from '@imageprep/pixels';
import { registerWorkerSteps } from '@imageprep/tasks';
import { beforeAll, describe, expect, it } from 'vitest';

beforeAll(() => {
  configureSharp();
  registerWorkerSteps();
});

const context = (): PipelineContext => ({
  signal: new AbortController().signal,
  log: () => {},
  seedKey: 'defaults',
  organizationId: 'test-org',
  sourceUpright: true,
  rng: createRng('defaults'),
});

describe('the job options in the pipeline', () => {
  // Inline snapshots store null for every untouched slider; each step must fall back to its default
  it('unset numeric options use the step defaults', async () => {
    const flags = {
      lens_ca_removal: true,
      lens_vignette_correction: true,
      lens_distortion_correction: true,
      purple_fringe_removal: true,
      despeckle: true,
      dust_scratch_removal: true,
      moire_removal: true,
      descreen: true,
      remove_color_cast: true,
      restore_faded: true,
      film_grain: true,
      red_eye_removal: true,
      deconvolution_sharpen: true,
      content_dewarp: true,
      quality_validation: true,
      dehaze: true,
    };
    const snapshot = {
      ...OPTION_DEFAULTS,
      output_format: 'png',
      denoise_method: 'bilateral',
      sharpen_amount: 50,
      watermark_text: 'wm',
      ...flags,
    };
    const steps = composePipeline(snapshot);
    expect(steps.map((s) => s.name)).toEqual(
      expect.arrayContaining([
        ...Object.keys(flags),
        'denoise_bilateral',
        'unsharp_mask',
        'text_watermark',
      ]),
    );
    const raster = makeRaster(128, 128, 3, 'srgb', new Uint8Array(128 * 128 * 3));
    for (let i = 0; i < raster.data.length; i += 3) raster.data.set([90, 120, 150], i);
    const result = await runPipeline(raster, steps, {
      ...context(),
      originalImage: { ...raster, data: (raster.data as Uint8Array).slice() },
    });
    expect(result.encoded!.contentType).toBe('image/png');
    expect(result.encoded!.bytes.length).toBeGreaterThan(0);
  });

  it('the optimize target reaches the encoder', async () => {
    const snapshot = {
      output_format: 'jpeg',
      quality: 95,
      optimize_file_size: true,
      optimize_target_bytes: 4000,
    };
    const noise = new Uint8Array(256 * 256 * 3);
    let state = 1;
    for (let i = 0; i < noise.length; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      noise[i] = state >>> 24;
    }
    const ctx = context();
    const result = await runPipeline(
      makeRaster(256, 256, 3, 'srgb', noise),
      composePipeline(snapshot).slice(-1),
      ctx,
    );
    const params = result.history[0]!.parameters as Record<string, number | boolean>;
    expect(params['target_bytes']).toBe(4000);
    expect(params['quality']).toBeLessThan(95);
    expect(params['met_target']).toBe(result.encoded!.bytes.length <= 4000);
    expect(ctx.qualityUsed).toBe(params['quality']);
  });
});
