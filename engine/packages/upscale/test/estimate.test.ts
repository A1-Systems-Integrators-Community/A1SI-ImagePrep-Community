// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The upscale estimate, and the thread and plan cases.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_SECONDS_PER_TILE,
  FILE_NAME,
  LIMIT_CAP_S,
  MODEL_MAX_INPUT_PIXELS,
  REASONS,
  cpuCount,
  estimateUpscale,
  inferenceThreads,
  largestInput,
  loadCalibration,
  planUpscale,
  recordObserved,
  saveCalibration,
  secondsPerTile,
  taskLimits,
  type Setting,
} from '../src/estimate.js';

let dataDir: string;
beforeEach(() => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-estimate-'));
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

const setting: Setting = { cpus: 12, threads: 4, workers: 2, provider: 'cpu' };
const est = (
  w: number,
  h: number,
  scale: number,
  s: Setting = setting,
  modelReason: string | null = null,
) => estimateUpscale(w, h, scale, { dataDir, setting: s, modelReason });

describe('inference threads (torch_threads)', () => {
  it.each([
    [12, 2, 4],
    [12, 1, 4],
    [2, 2, 1],
    [1, 2, 1],
    [8, 2, 3],
    [16, 4, 3],
  ])('%i cores and %i workers give %i', (cpus, workers, expected) => {
    expect(inferenceThreads(cpus, workers)).toBe(expected);
  });

  it('takes a positive override, and ignores the rest', () => {
    expect(inferenceThreads(12, 2, 7)).toBe(7);
    expect(inferenceThreads(12, 2, 0)).toBe(4);
    expect(inferenceThreads(12, 2, -1)).toBe(4);
    expect(inferenceThreads(Number.NaN, Number.NaN)).toBe(1);
    expect(cpuCount()).toBeGreaterThanOrEqual(1);
  });
});

describe('plan', () => {
  it('uses Lanczos above the cap and without a usable model, and says why', () => {
    expect(planUpscale(3000, 3000, null)).toEqual({
      backend: 'lanczos',
      reason_code: 'input_too_large',
      reason: `the input is above 2000000 px, the model's limit`,
    });
    expect(planUpscale(100, 100, REASONS.model_missing)).toEqual({
      backend: 'lanczos',
      reason_code: 'model_missing',
      reason: 'the Real-ESRGAN weights are missing',
    });
    expect(planUpscale(100, 100, null)).toEqual({
      backend: 'realesrgan',
      reason_code: null,
      reason: null,
    });
  });

  it('caps the model at two megapixels', () => {
    expect(MODEL_MAX_INPUT_PIXELS).toBe(2_000_000);
    expect(largestInput()).toEqual([1414, 1414]);
  });
});

describe('estimate', () => {
  it('says when there is no measurement yet', () => {
    const r = est(1024, 1024, 4);
    expect([r.calibrated, r.is_estimate, r.tiles, r.backend]).toEqual([
      false,
      true,
      64,
      'realesrgan',
    ]);
    expect(r.seconds_min).toBeLessThan(r.seconds);
    expect(r.seconds).toBeLessThan(r.seconds_max);
    expect([r.output_width, r.output_height, r.max_input_pixels]).toEqual([4096, 4096, 2_000_000]);
  });

  it('uses a measurement kept in the data folder', () => {
    saveCalibration(dataDir, setting, 2.0, undefined, () => 1_700_000_000_500);
    expect(JSON.parse(readFileSync(path.join(dataDir, FILE_NAME), 'utf8'))).toEqual({
      seconds_per_tile: 2,
      setting,
      measured_at: 1_700_000_000,
    });
    const r = est(1024, 1024, 4);
    expect([r.calibrated, r.seconds, r.seconds_min, r.seconds_max]).toEqual([true, 128, 76, 205]);
  });

  it.each(['threads', 'workers', 'cpus', 'provider'] as const)(
    'drops it when %s changes',
    (key) => {
      saveCalibration(dataDir, setting, 2.0);
      expect(loadCalibration(dataDir, setting)).not.toBeNull();
      const changed = { ...setting, [key]: key === 'provider' ? 'coreml' : 3 } as Setting;
      expect(loadCalibration(dataDir, changed)).toBeNull();
      expect(est(1024, 1024, 4, changed).calibrated).toBe(false);
    },
  );

  it.each(['not json', '{}', '{"seconds_per_tile": "x", "setting": {}}', '[]', 'null'])(
    'ignores a broken file: %s',
    (text) => {
      writeFileSync(path.join(dataDir, FILE_NAME), text);
      expect(loadCalibration(dataDir, setting)).toBeNull();
    },
  );

  it('ignores a setting with more keys, and keeps a missing date as null', () => {
    writeFileSync(
      path.join(dataDir, FILE_NAME),
      JSON.stringify({ seconds_per_tile: 2, setting: { ...setting, extra: 1 } }),
    );
    expect(loadCalibration(dataDir, setting)).toBeNull();
    writeFileSync(path.join(dataDir, FILE_NAME), JSON.stringify({ seconds_per_tile: 2, setting }));
    expect(loadCalibration(dataDir, setting)).toEqual({ seconds_per_tile: 2, measured_at: null });
  });

  it('ignores an absurd figure', () => {
    saveCalibration(dataDir, setting, 2.0);
    recordObserved(dataDir, setting, -1);
    recordObserved(dataDir, setting, 10_000);
    recordObserved(dataDir, setting, Number.NaN);
    expect(loadCalibration(dataDir, setting)?.seconds_per_tile).toBe(2);
  });

  it('folds observed runs in', () => {
    recordObserved(dataDir, setting, 2.0);
    recordObserved(dataDir, setting, 4.0);
    expect(loadCalibration(dataDir, setting)?.seconds_per_tile).toBe(3);
  });

  it('logs a failed write and does not throw', () => {
    // a folder where the file goes: the rename fails (no chmod: it would pass on Windows and as root)
    mkdirSync(path.join(dataDir, FILE_NAME));
    mkdirSync(path.join(dataDir, FILE_NAME, 'x'));
    const logged: string[] = [];
    saveCalibration(dataDir, setting, 2.0, (m) => logged.push(m));
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/^Could not store the upscale calibration: /);
    expect(loadCalibration(dataDir, setting)).toBeNull();
  });

  it('answers Lanczos at once, with the reason', () => {
    const big = est(2000, 2000, 2);
    expect([big.backend, big.reason_code, big.tiles, big.seconds, big.calibrated]).toEqual([
      'lanczos',
      'input_too_large',
      0,
      1,
      true,
    ]);
    expect(est(100, 100, 2, setting, REASONS.model_missing).reason_code).toBe('model_missing');
  });

  it('refuses a scale it does not have and an output past the limits', () => {
    expect(() => est(10, 10, 5)).toThrow('Unsupported scale factor 5. Supported: [2, 3, 4]');
    expect(() => est(1900, 1900, 4)).toThrow(/refused/); // 7600 x 7600 is past the 50 MP limit
  });

  it('gives a task minutes, up to the cap', () => {
    const [soft, hard] = taskLimits(dataDir, setting);
    expect(hard).toBe(soft + 30);
    expect(soft).toBeGreaterThan(600);
    saveCalibration(dataDir, setting, 1000);
    expect(taskLimits(dataDir, setting)[0]).toBe(LIMIT_CAP_S);
  });

  it('takes the default figure from the core count', () => {
    expect(secondsPerTile(dataDir, setting)[0]).toBe(DEFAULT_SECONDS_PER_TILE[0]);
    expect(secondsPerTile(dataDir, { ...setting, cpus: 2 })[0]).toBe(DEFAULT_SECONDS_PER_TILE[1]);
  });
});
