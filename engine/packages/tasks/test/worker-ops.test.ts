// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The `process` op's halves, run in-process on a staged folder: every `cv` step registered, the split around the upscale
// step, the thumbnails op, and the hooks of the modules the worker was given (a made-up one here).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { WorkerContext } from '@imageprep/procs';
import {
  estimateJob,
  externalStep,
  makeRaster,
  registerStep,
  StepError,
  upscaleResample,
} from '@imageprep/pixels';
import {
  NOT_DECODED,
  ORIGINAL_FILE,
  RASTER_FILE,
  pipelineHandler,
  processAnswer,
  STEPS_DIFFER,
  type PipelineModule,
} from '../src/index.js';
import { photo, withSteps } from './helpers.js';
import { NOTE, sketchModule, stampPlan } from './sketch.js';
import { limit } from '../../../test/machine.mjs';

let folder: string;
const progress: number[] = [];
const ctx = (): WorkerContext => ({
  signal: new AbortController().signal,
  progress: (v) => void progress.push(Number(v)),
  log: () => {},
});
const run = (payload: unknown, c: WorkerContext = ctx(), modules: readonly PipelineModule[] = []) =>
  Promise.resolve(pipelineHandler(folder, modules)(withSteps(payload, modules), c));
let n = 0;
const name = (prefix: string) => `${prefix}${++n}.bin`;

beforeAll(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'imageprep-ops-'));
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const base = { op: 'process', organizationId: '1', memoryBytes: 2 ** 31 };
async function stage(data?: Buffer): Promise<string> {
  const file = name('in');
  writeFileSync(path.join(folder, file), data ?? (await photo(96, 64, 'jpeg')));
  return file;
}
const parse = (raw: unknown) => processAnswer.parse(raw);

describe('cv is registered in the worker', () => {
  it(
    'runs a job with every cv option on, through the one registration',
    async () => {
      const answer = parse(
        await run({
          ...base,
          input: await stage(await photo(160, 120, 'png')),
          output: name('out'),
          pipelineWorkers: 2,
          options: {
            output_format: 'png',
            quality: 90,
            denoise_method: 'nlm',
            denoise_strength: 20,
            dehaze: true,
            lens_ca_removal: true,
            lens_vignette_correction: true,
            lens_distortion_correction: true,
            lens_distortion_k1: 0.01,
            purple_fringe_removal: true,
            despeckle: true,
            dust_scratch_removal: true,
            moire_removal: true,
            descreen: true,
            auto_trim: true,
            remove_color_cast: true,
            restore_faded: true,
            binarize: false,
            invert_negative: false,
            content_dewarp: true,
            deskew: true,
            red_eye_removal: true,
            crop_mode: 'face_aware',
            target_width: 64,
            target_height: 64,
          },
        }),
      );
      const ops = answer.history.map((h) => h.operation);
      for (const op of [
        'denoise_nlm',
        'dehaze',
        'lens_ca_removal',
        'despeckle',
        'moire_removal',
        'descreen',
        'content_dewarp',
        'deskew',
        'face_aware_crop',
        'red_eye_removal',
      ]) {
        expect(ops).toContain(op);
      }
    },
    limit(120_000),
  );

  it('quality validation compares with the decoded original and stores its metrics', async () => {
    const answer = parse(
      await run({
        ...base,
        input: await stage(),
        output: name('out'),
        options: { output_format: 'png', quality_validation: true, brightness: 20 },
      }),
    );
    expect(answer.qualityMetrics).toMatchObject({ passed: expect.any(Boolean) });
    expect(answer.qualityMetrics!['ssim']).toBeGreaterThan(0.5);
  });
});

describe('a job split around the upscale step equals the whole job', () => {
  const options = {
    output_format: 'png',
    quality: 90,
    target_width: 48,
    upscale_scale: 2,
    film_grain: true,
    quality_validation: true,
    stamp: 'blue',
    stamp_note: true,
  };

  it.each([
    ['every step', []],
    ['the steps the head left out', ['stamp']],
  ])(
    'head, the upscale, then tail give the bytes of one worker (seed, original and skips carried): %s',
    async (_, dropped) => {
      const skipSteps = vi.fn(async () => dropped);
      const modules = [{ ...sketchModule, skipSteps }];
      const common = { ...base, options, handed: { sketch: { name: 'one.jpg' } } };
      const source = await photo(96, 64, 'jpeg');
      const whole = parse(
        await run({ ...common, input: await stage(source), output: name('whole') }, ctx(), modules),
      );
      const wholeBytes = readFileSync(path.join(folder, 'whole' + n + '.bin'));
      const operations = whole.history.map((h) => h.operation);
      expect(operations).toEqual(
        [
          'resize',
          'upscale',
          'film_grain',
          'stamp',
          'stamp_note',
          'quality_validation',
          'format_conversion',
        ].filter((step) => !dropped.includes(step)),
      );

      progress.length = 0;
      const head = parse(
        await run(
          { ...common, phase: 'head', input: await stage(source), output: name('unused') },
          ctx(),
          modules,
        ),
      );
      expect(head.raster).toEqual({ width: 48, height: 32, channels: 3 });
      expect(head.history.map((h) => h.operation)).toEqual(['resize']);
      expect(head.skip).toEqual(dropped);
      expect(progress[0]).toBe(0); // the first step of the whole list
      const raster = readFileSync(path.join(folder, RASTER_FILE));
      const original = readFileSync(path.join(folder, ORIGINAL_FILE));
      rmSync(path.join(folder, RASTER_FILE));
      rmSync(path.join(folder, ORIGINAL_FILE));
      const up = await upscaleResample(makeRaster(48, 32, 3, 'srgb', new Uint8Array(raster)), 2);
      const rasterName = name('raster');
      const originalName = name('original');
      writeFileSync(path.join(folder, rasterName), up.data as Uint8Array);
      writeFileSync(path.join(folder, originalName), original);
      progress.length = 0;
      skipSteps.mockClear();
      const tail = parse(
        await run(
          {
            ...common,
            phase: 'tail',
            input: rasterName,
            output: name('tail'),
            seedKey: head.seedKey,
            skip: head.skip,
            raster: { width: 96, height: 64, channels: 3 },
            original: { name: originalName, ...head.original! },
          },
          ctx(),
          modules,
        ),
      );
      expect(skipSteps).not.toHaveBeenCalled(); // it was told what was skipped
      expect(Math.min(...progress)).toBeGreaterThan(1 / 7); // resize and upscale are steps 0 and 1 of 7
      const tailBytes = readFileSync(path.join(folder, 'tail' + n + '.bin'));
      expect(tailBytes.equals(wholeBytes)).toBe(true);
      expect(tailBytes.subarray(-NOTE.length).toString('latin1')).toBe(NOTE);
      expect(tail.qualityMetrics).toEqual(whole.qualityMetrics);
      expect([...head.history, ...tail.history].map((h) => h.operation)).toEqual(
        operations.filter((o) => o !== 'upscale'),
      );
    },
    limit(120_000),
  );

  it('a split needs an upscale step, and a tail its raster and seed', async () => {
    await expect(
      run({
        ...base,
        phase: 'head',
        input: await stage(),
        output: name('o'),
        options: { output_format: 'png' },
      }),
    ).rejects.toThrow(/no upscale step/);
    await expect(
      run({
        ...base,
        phase: 'tail',
        input: await stage(),
        output: name('o'),
        options: { upscale_scale: 2 },
      }),
    ).rejects.toThrow(/needs its raster/);
  });
});

describe('the thumbnails op', () => {
  it('writes the three WebP files and describes them', async () => {
    const input = await stage(await photo(300, 200, 'jpeg'));
    const answer = (await run({ op: 'thumbnails', input })) as {
      thumbnails: { size: number; width: number; height: number; file: string }[];
    };
    expect(answer.thumbnails.map((t) => [t.size, t.width, t.height])).toEqual([
      [96, 96, 64],
      [200, 200, 133],
      [400, 300, 200],
    ]);
    for (const t of answer.thumbnails) {
      const meta = await sharp(readFileSync(path.join(folder, t.file))).metadata();
      expect([meta.format, meta.width]).toEqual(['webp', t.width]);
      rmSync(path.join(folder, t.file));
    }
  });
});

describe('an original a module decoded', () => {
  const decoded = (over = {}) => ({
    by: 'sketch',
    space: 'srgb',
    info: { width: 40, height: 30, done: true },
    ...over,
  });
  const rgb = () => {
    const input = name('rgb');
    writeFileSync(path.join(folder, input), Buffer.alloc(40 * 30 * 3, 120));
    return input;
  };
  const seedKey = 'c'.repeat(64);
  const options = { output_format: 'png', target_width: 20 };
  const op = (over: Record<string, unknown>, modules = [sketchModule]) =>
    run({ ...base, input: rgb(), output: name('out'), options, seedKey, ...over }, ctx(), modules);

  it("is finished by the module named, and answers with its row and the host's seed", async () => {
    const answer = parse(await op({ decoded: decoded() }));
    expect(answer.decodeRow).toMatchObject({
      operation: 'sketch_decode',
      parameters: { info: { width: 40, height: 30 } },
    });
    expect([answer.width, answer.height, answer.seedKey]).toEqual([20, 15, seedKey]);
    expect([answer.change, answer.recordOrientation]).toEqual([null, false]);
  });

  it('is refused without its seed or its module', async () => {
    await expect(op({ decoded: decoded(), seedKey: undefined })).rejects.toThrow(/needs its seed/);
    await expect(op({ decoded: decoded({ by: 'other' }) })).rejects.toThrow(/no module/);
    await expect(op({ decoded: decoded() }, [])).rejects.toThrow(/no module/);
  });

  it('is what thumbnails are cut from, with a code when it cannot be finished', async () => {
    const cut = (done: boolean, by = 'sketch') =>
      run(
        {
          op: 'thumbnails',
          input: rgb(),
          decoded: decoded({ by, info: { width: 40, height: 30, done } }),
        },
        ctx(),
        [sketchModule],
      );
    const { thumbnails } = (await cut(true)) as {
      thumbnails: { width: number; file: string }[];
    };
    expect(thumbnails.map((t) => t.width)).toEqual([40, 40, 40]); // never enlarged
    for (const t of thumbnails) rmSync(path.join(folder, t.file));
    await expect(cut(false)).rejects.toMatchObject({ code: NOT_DECODED });
    await expect(cut(true, 'other')).rejects.toThrow(/no module/);
  });
});

describe('the modules the worker was given', () => {
  it('are the host’s, or the picture fails before it is decoded: a step one of them lacks would be skipped unseen', async () => {
    const at = async (steps: unknown, modules: readonly PipelineModule[]) =>
      run(
        {
          ...base,
          input: await stage(Buffer.from('not decoded')),
          output: name('out'),
          options: { output_format: 'png', stamp: 'blue' },
          steps,
        },
        ctx(),
        modules,
      );
    const refused = { message: STEPS_DIFFER, code: 'step_refused' };
    await expect(at(['stamp', 'format_conversion'], [])).rejects.toMatchObject(refused);
    await expect(at(['format_conversion'], [sketchModule])).rejects.toMatchObject(refused);
    await expect(at(undefined, [])).rejects.toMatchObject(refused);
    // the same steps on both sides: the file is looked at
    await expect(at(['format_conversion'], [])).rejects.not.toMatchObject(refused);
  });

  it('registers each module once per process, prepares every image, and drops the steps a module names', async () => {
    const registerSteps = vi.fn();
    const seen: unknown[] = [];
    const module: PipelineModule = {
      id: 'stamps',
      plan: stampPlan,
      registerSteps,
      prepare: ({ handed, organizationId, options }) =>
        void seen.push([handed, organizationId, options['stamp']]),
      skipSteps: async ({ steps, raster }) => {
        expect(steps.map((s) => s.name)).toEqual(['stamp', 'format_conversion']);
        expect(raster.width).toBe(96);
        return ['stamp'];
      },
    };
    const payload = async () => ({
      ...base,
      input: await stage(),
      output: name('out'),
      options: { output_format: 'png', stamp: 'blue' },
      pipelineWorkers: 3,
    });
    for (const handed of [{ stamps: 'for this module', other: 'not for it' }, undefined]) {
      const answer = parse(
        await run({ ...(await payload()), ...(handed ? { handed } : {}) }, ctx(), [
          module,
          { id: 'other' },
        ]),
      );
      expect(answer.skip).toEqual(['stamp']);
      expect(answer.history.map((h) => h.operation)).toEqual(['format_conversion']);
    }
    expect(registerSteps.mock.calls).toEqual([[{ pipelineWorkers: 3 }]]);
    expect(seen).toEqual([
      ['for this module', '1', 'blue'],
      [undefined, '1', 'blue'],
    ]);
  });

  it('starts a step once the host was told of it: most of them hold the thread', async () => {
    const events: string[] = [];
    const names = ['told_one', 'told_two'];
    const module: PipelineModule = {
      id: 'told',
      plan: { steps: () => names.map((n) => externalStep(n, 'told')), bytesPerPixel: () => 0 },
      registerSteps: () =>
        names.forEach((n) =>
          registerStep(n, async (raster) => {
            events.push(n);
            return raster;
          }),
        ),
    };
    // A line leaves in a later turn of the event loop, as on Windows
    const slowly: WorkerContext = {
      ...ctx(),
      progress: async (value) => {
        for (let turn = 0; turn < 3; turn++) await new Promise((r) => setImmediate(r));
        events.push(`told ${Math.round(Number(value) * 3)}`);
      },
    };
    const options = { output_format: 'png' };
    await run({ ...base, input: await stage(), output: name('out'), options }, slowly, [module]);
    expect(events).toEqual(['told 0', 'told_one', 'told 1', 'told_two', 'told 2']);
  });

  it("counts a module's memory before anything is decoded", async () => {
    const options = { output_format: 'png', stamp: 'blue' };
    const { peakBytes } = estimateJob(1200, 900, options, [stampPlan]);
    const input = await stage(await photo(1200, 900, 'jpeg'));
    const at = (memoryBytes: number, modules: readonly PipelineModule[]) =>
      run({ ...base, input, output: name('out'), options, memoryBytes }, ctx(), modules);
    await expect(at(peakBytes - 1, [sketchModule])).rejects.toMatchObject({
      message: expect.stringMatching(/^This job needs about/),
      code: 'memory_estimate',
    });
    expect(parse(await at(peakBytes, [sketchModule])).history[0]!.operation).toBe('stamp');
  });

  it("a module's prepare may fail the image with a message the person may read", async () => {
    const module: PipelineModule = {
      id: 'stamps',
      prepare: () => {
        throw new StepError('There is no ink.');
      },
    };
    await expect(
      run({ ...base, input: await stage(), output: name('out'), options: {} }, ctx(), [module]),
    ).rejects.toMatchObject({ message: 'There is no ink.', code: 'step_refused' });
  });
});
