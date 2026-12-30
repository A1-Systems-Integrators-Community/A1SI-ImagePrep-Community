// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The estimate port and `processing.calibrate_upscale`: this machine's setting, the stored measurement, the limits'
// refusal, a skipped measurement.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrate, openDatabase, type Db } from '@imageprep/db';
import { createJobs, type Jobs } from '@imageprep/jobs';
import { CALIBRATION_FILE, loadCalibration, resetModelState } from '@imageprep/upscale';
import { CALIBRATE_UPSCALE_TASK, createUpscaleSupport } from '../src/index.js';

const mocks = vi.hoisted(() => ({ calibrate: vi.fn() }));
vi.mock('@imageprep/upscale', async (importOriginal) => {
  const original = await importOriginal<typeof import('@imageprep/upscale')>();
  mocks.calibrate.mockImplementation(original.calibrate);
  return { ...original, calibrate: mocks.calibrate };
});

let dir: string;
let model: string;
beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-upscale-tasks-'));
  model = path.join(dir, 'model.onnx');
  writeFileSync(model, 'not a model: the estimate only asks whether the file is there');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => resetModelState());

const support = (modelFile: string | null = model, entry: string | null = null) =>
  createUpscaleSupport({
    dataDir: dir,
    tempRoot: path.join(dir, 'tmp'),
    entry,
    nodeModules: path.join(dir, 'node_modules'),
    modelFile,
    pipelineSlots: 2,
  });

describe('the estimate port', () => {
  it('answers for this machine: the default figure until a measurement is stored, then the stored one', () => {
    rmSync(path.join(dir, CALIBRATION_FILE), { force: true });
    const s = support();
    expect(s.estimate.scales).toEqual([2, 3, 4]);
    const first = s.estimate.estimate(1024, 1024, 4);
    expect([first.backend, first.calibrated, first.is_estimate, first.output_width]).toEqual([
      'realesrgan',
      false,
      true,
      4096,
    ]);
    writeFileSync(
      path.join(dir, CALIBRATION_FILE),
      JSON.stringify({
        seconds_per_tile: 2,
        setting: s.setting,
        measured_at: Math.floor(Date.now() / 1000),
      }),
    );
    expect(loadCalibration(dir, s.setting)).not.toBeNull();
    const stored = s.estimate.estimate(1024, 1024, 4);
    expect([stored.calibrated, stored.seconds]).toEqual([true, 128]);
    rmSync(path.join(dir, CALIBRATION_FILE), { force: true });
  });

  it('says Lanczos with the reason when there is no model, or the input is past the model limit', () => {
    const none = support(null).estimate.estimate(100, 100, 2);
    expect([none.backend, none.reason_code, none.calibrated]).toEqual([
      'lanczos',
      'model_missing',
      true,
    ]);
    const big = support().estimate.estimate(2000, 2000, 2);
    expect([big.backend, big.reason_code]).toEqual(['lanczos', 'input_too_large']);
  });

  it("turns the limits' refusal into a RangeError for the route's output_too_large", () => {
    expect(() => support().estimate.estimate(9000, 9000, 4)).toThrow(RangeError);
    expect(() => support().estimate.estimate(9000, 9000, 4)).toThrow(
      /too large|limit|pixels|refused/i,
    );
    // a scale the step lacks is the route's own refusal (`unsupported_scale`); here it is the package's error
    expect(() => support().estimate.estimate(100, 100, 7)).toThrow(RangeError);
  });

  it('uses the pipeline slots for the threads and the platform for the accelerator', () => {
    const mac = createUpscaleSupport({ ...optionsFor(), platform: 'darwin' });
    const win = createUpscaleSupport({ ...optionsFor(), platform: 'win32' });
    const linux = createUpscaleSupport({ ...optionsFor(), platform: 'linux' });
    expect([mac.setting.provider, win.setting.provider, linux.setting.provider]).toEqual([
      'coreml',
      'dml',
      'cpu',
    ]);
    expect(mac.setting.workers).toBe(2);
    expect(mac.config().accelerator).toBe('coreml');
    expect(linux.config().accelerator).toBeNull();
    expect(mac.config().entry).toBe('');
  });
});

function optionsFor() {
  return {
    dataDir: dir,
    tempRoot: path.join(dir, 'tmp'),
    entry: null,
    nodeModules: path.join(dir, 'node_modules'),
    modelFile: model,
    pipelineSlots: 2,
  };
}

describe('processing.calibrate_upscale', () => {
  let db: Db;
  let jobs: Jobs;
  beforeEach(async () => {
    db = await openDatabase({ path: ':memory:' });
    migrate(db);
    jobs = createJobs({ db, schedules: {} });
    rmSync(path.join(dir, CALIBRATION_FILE), { force: true });
  });
  afterEach(async () => {
    await db.destroy();
  });
  const result = async (id: string) =>
    JSON.parse(
      (
        await db
          .selectFrom('taskqueue_queuedtask')
          .select('result')
          .where('id', '=', id)
          .executeTakeFirstOrThrow()
      ).result ?? 'null',
    );

  it('registers on the pipeline queue, 120 s soft and 150 s hard', async () => {
    support().register(jobs);
    expect(jobs.task('processing.calibrate_upscale')!.definition).toMatchObject({
      queue: 'pipeline',
      softTimeLimitSeconds: 120,
      timeLimitSeconds: 150,
    });
    expect(CALIBRATE_UPSCALE_TASK.name).toBe('processing.calibrate_upscale');
  });

  it('is skipped, with the reason, when the model is not there', async () => {
    support(null).register(jobs);
    const id = await jobs.enqueue('processing.calibrate_upscale', []);
    await jobs.runPending();
    expect(await result(id)).toEqual({
      status: 'skipped',
      reason: expect.stringContaining('weights'),
    });
  });

  it('stores the measured figure for the estimate and answers it to three places', async () => {
    const s = support();
    s.register(jobs);
    mocks.calibrate.mockResolvedValueOnce({
      status: 'success',
      seconds_per_tile: 1.23456,
      provider: 'cpu',
    });
    const id = await jobs.enqueue('processing.calibrate_upscale', []);
    await jobs.runPending();
    expect(await result(id)).toEqual({ status: 'success', seconds_per_tile: 1.235 });
    expect(loadCalibration(dir, s.setting)?.seconds_per_tile).toBeCloseTo(1.23456, 5);
    expect(s.estimate.estimate(512, 512, 2).calibrated).toBe(true);
  });

  it('passes a skipped answer from the worker through, storing nothing', async () => {
    support().register(jobs);
    mocks.calibrate.mockResolvedValueOnce({
      status: 'skipped',
      reason: 'the model would not load',
    });
    const id = await jobs.enqueue('processing.calibrate_upscale', []);
    await jobs.runPending();
    expect(await result(id)).toEqual({ status: 'skipped', reason: 'the model would not load' });
    expect(loadCalibration(dir, support().setting)).toBeNull();
  });
});
