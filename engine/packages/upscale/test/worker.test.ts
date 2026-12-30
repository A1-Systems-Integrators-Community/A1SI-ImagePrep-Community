// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The step across processes: the bundled `upscale` worker under the `upscale` profile (Node's permission flags, its
// own folder, the watchdog), progress per tile, cancel, Lanczos only with a reason, and the host's answer to a worker
// that crashes, hangs, throws or lies.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { makeRaster } from '@imageprep/pixels';
import { ProcError } from '@imageprep/procs';
import { createHandler } from '../src/handler.js';
import {
  calibrate,
  modelReason,
  resetModelState,
  runUpscale,
  upscaleMemoryBytes,
  type UpscaleConfig,
} from '../src/host.js';
import { REASONS } from '../src/estimate.js';
import { TaskCancelled } from '../src/progress.js';
import type { Provider } from '../src/session.js';
import { here, noise, ort, tinyModel } from './helpers.js';
import { limit } from '../../../test/machine.mjs';

const engineRoot = path.resolve(here, '../../..');
const bundleDir = path.join(here, '.bundle');
const tiny = tinyModel();
let temp: string;
let entry: string;
let fake: string;

beforeAll(() => {
  // Inside the package, so `onnxruntime-node` and `sharp` resolve from the workspace's node_modules.
  rmSync(bundleDir, { recursive: true, force: true });
  buildSync({
    entryPoints: {
      upscale: path.join(here, '../src/worker/upscale.ts'),
      fake: path.join(here, 'fixtures/fake-worker.ts'),
    },
    outdir: bundleDir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['onnxruntime-node', 'sharp'],
    banner: {
      js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
    logLevel: 'silent',
  });
  entry = path.join(bundleDir, 'upscale.mjs');
  fake = path.join(bundleDir, 'fake.mjs');
});
afterAll(() => {
  rmSync(bundleDir, { recursive: true, force: true });
  rmSync(tiny.dir, { recursive: true, force: true });
});
beforeEach(() => {
  resetModelState();
  temp = mkdtempSync(path.join(os.tmpdir(), 'imageprep-upscale-w-'));
  return () => rmSync(temp, { recursive: true, force: true });
});

const config = (over: Partial<UpscaleConfig> = {}): UpscaleConfig => ({
  entry,
  tempRoot: temp,
  // the natives (onnxruntime-node, sharp): all the worker reads besides its folder and the model's
  readPaths: [path.join(engineRoot, 'node_modules')],
  modelFile: tiny.file,
  modelSha256: tiny.sha256,
  accelerator: null,
  threads: 2,
  deadlineMs: limit(60_000),
  memoryBytes: 2 * 2 ** 30,
  ...over,
});

const raster = (w: number, h: number, channels: 3 | 4 = 3) =>
  makeRaster(w, h, channels, 'srgb', noise(w, h, channels));
const leftovers = () => readdirSync(temp);

describe('the upscale worker', () => {
  it('U-02: runs the model in its folder, reports each tile and the provider, and gives what this process gives', async () => {
    const src = raster(300, 140);
    const tiles: Array<[number, number]> = [];
    const out = await runUpscale(src, 4, config(), { onTile: (d, t) => void tiles.push([d, t]) });
    expect(out.params).toEqual({ backend: 'realesrgan', tiles: 6, provider: 'cpu' });
    expect([out.raster.width, out.raster.height, out.raster.channels]).toEqual([1200, 560, 3]);
    expect(tiles).toEqual([0, 1, 2, 3, 4, 5, 6].map((d) => [d, 6]));
    expect(typeof out.observedSecondsPerTile).toBe('number');
    // the same bytes as the handler in this process
    const folder = mkdtempSync(path.join(temp, 'x-'));
    writeFileSync(path.join(folder, 'i'), src.data as Uint8Array);
    await createHandler({ loadOrt: async () => ort })(
      {
        op: 'upscale',
        folder,
        input: 'i',
        output: 'o',
        width: 300,
        height: 140,
        channels: 3,
        scale: 4,
        model: { file: tiny.file, sha256: tiny.sha256 },
        accelerator: null,
        threads: 1,
      },
      { signal: new AbortController().signal, progress: () => undefined },
    );
    const local = new Uint8Array(readFileSync(path.join(folder, 'o')));
    expect(Buffer.from(out.raster.data as Uint8Array).equals(Buffer.from(local))).toBe(true);
    rmSync(folder, { recursive: true });
    expect(leftovers()).toEqual([]);
  });

  it('keeps an alpha channel and a smaller scale', async () => {
    const out = await runUpscale(raster(40, 30, 4), 2, config());
    expect([out.raster.width, out.raster.height, out.raster.channels]).toEqual([80, 60, 4]);
    expect(out.observedSecondsPerTile).toBeNull(); // one tile: no measured speed
  });

  it('stops on a cancel: TaskCancelled, nothing kept, no Lanczos', async () => {
    const controller = new AbortController();
    const seen: number[] = [];
    await expect(
      runUpscale(raster(1024, 768), 2, config(), {
        signal: controller.signal,
        onTile: (done) => {
          seen.push(done);
          if (done === 2) controller.abort();
        },
      }),
    ).rejects.toBeInstanceOf(TaskCancelled);
    expect(Math.max(...seen)).toBeLessThan(48);
    expect(leftovers()).toEqual([]);
  });

  it('stops when the tile callback finds the job cancelled', async () => {
    await expect(
      runUpscale(raster(1024, 512), 2, config(), {
        onTile: (done) => {
          if (done === 1) throw new TaskCancelled();
        },
      }),
    ).rejects.toBeInstanceOf(TaskCancelled);
    expect(leftovers()).toEqual([]);
  });

  it('never starts for a cancel that came first', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      runUpscale(raster(20, 20), 2, config(), { signal: controller.signal }),
    ).rejects.toBeInstanceOf(TaskCancelled);
  });

  it('uses Lanczos without a model, and says why', async () => {
    const out = await runUpscale(raster(16, 16), 3, config({ modelFile: null }));
    expect(out.params).toEqual({
      backend: 'lanczos',
      reason_code: 'model_missing',
      reason: REASONS.model_missing,
    });
    expect(out.raster.width).toBe(48);
    expect(modelReason({ modelFile: path.join(temp, 'nothing.onnx') })).toBe(REASONS.model_missing);
  });

  it('U-04: does not run a model file that is not the pinned one, and remembers it', async () => {
    const logged: string[] = [];
    const cfg = config({ modelSha256: '0'.repeat(64) });
    const out = await runUpscale(raster(16, 16), 2, cfg, { log: (m) => logged.push(m) });
    expect(out.params).toEqual({
      backend: 'lanczos',
      reason_code: 'model_missing',
      reason: REASONS.model_mismatch,
    });
    expect(logged).toEqual([
      `Real-ESRGAN model not used: ${REASONS.model_mismatch}; upscale uses Lanczos`,
    ]);
    expect(modelReason(cfg)).toBe(REASONS.model_mismatch); // the estimate says so before the next job
  });

  it('says why when the file is not a model at all', async () => {
    const file = path.join(temp, 'junk.onnx');
    writeFileSync(file, 'not a model');
    const { createHash } = await import('node:crypto');
    const out = await runUpscale(
      raster(16, 16),
      2,
      config({
        modelFile: file,
        modelSha256: createHash('sha256').update('not a model').digest('hex'),
        readPaths: [path.join(engineRoot, 'node_modules'), temp],
      }),
    );
    expect(out.params).toMatchObject({
      reason_code: 'model_missing',
      reason: REASONS.model_unloadable,
    });
  });

  it('uses Lanczos above the cap without starting the model, whatever the worker claims about it', async () => {
    const file = path.join(temp, 'hang.onnx');
    writeFileSync(file, 'x');
    const cfg = config({ modelFile: file, entry: fake });
    // the stand-in worker answers a 1500 px wide request with model_unusable: true, which is refused as an answer
    await expect(runUpscale(raster(1500, 1400), 2, cfg)).rejects.toThrow(
      'The upscale worker gave an invalid answer.',
    );
    expect(modelReason(cfg)).toBeNull();
    // the real worker does not claim it
    const real = await runUpscale(raster(1500, 1400), 2, config({ modelFile: file }));
    expect(real.params).toMatchObject({ backend: 'lanczos', reason_code: 'input_too_large' });
    expect(modelReason(cfg)).toBeNull();
  });

  it('refuses a scale it does not have, an output past the limits, and a raster it cannot take', async () => {
    await expect(runUpscale(raster(10, 10), 5, config())).rejects.toThrow(
      'Unsupported scale factor 5',
    );
    await expect(runUpscale(raster(4000, 4000), 4, config())).rejects.toThrow(
      'Upscale x4 of a 4000x4000 image is refused',
    );
    await expect(runUpscale({ ...raster(4, 4), depth: 16 }, 2, config())).rejects.toThrow(
      /8-bit RGB or RGBA/,
    );
  });
});

describe('the host against a worker that misbehaves', () => {
  const modelNamed = (name: string) => {
    const file = path.join(temp, name);
    writeFileSync(file, 'x');
    // The start of a worker counts in it, and what is left must be enough for a second one
    return config({ entry: fake, modelFile: file, deadlineMs: limit(2000) });
  };

  it.each(['crash.onnx', 'fail.onnx'])('%s: Lanczos with model_failed, logged', async (name) => {
    const logged: string[] = [];
    const out = await runUpscale(raster(16, 16), 2, modelNamed(name), {
      log: (m) => logged.push(m),
    });
    expect(out.params).toEqual({
      backend: 'lanczos',
      reason_code: 'model_failed',
      reason: REASONS.model_failed,
    });
    expect(logged[0]).toMatch(
      /^Real-ESRGAN inference failed \((crashed|failed)\); upscale uses Lanczos$/,
    );
  });

  it('a worker past its deadline fails the image: no Lanczos for time', async () => {
    const err = await runUpscale(raster(16, 16), 2, modelNamed('hang.onnx')).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ProcError);
    expect(['budget', 'deadline']).toContain((err as ProcError).kind);
    expect(leftovers().filter((n) => n !== 'hang.onnx')).toEqual([]);
  });

  it.each(['oversize.onnx', 'dir.onnx', 'lie.onnx'])(
    '%s: an output or an answer that is not what was asked is refused, and nothing is kept',
    async (name) => {
      await expect(runUpscale(raster(16, 16), 2, modelNamed(name))).rejects.toThrow(
        'The upscale worker gave an invalid answer.',
      );
      expect(leftovers().filter((n) => n !== name)).toEqual([]);
    },
  );

  it("takes the worker's word that the model cannot be used, in the texts this package writes", async () => {
    const cfg = modelNamed('unusable.onnx');
    const out = await runUpscale(raster(16, 16), 2, cfg);
    expect(out.params).toEqual({
      backend: 'lanczos',
      reason_code: 'model_missing',
      reason: REASONS.model_unloadable,
    });
    expect(modelReason(cfg)).toBe(REASONS.model_unloadable);
  });

  it.each([
    ['tiles.onnx', null, "a tile count that is not the grid's"],
    ['provider.onnx', null, 'an accelerator that was not asked for'],
    ['provider.onnx', 'dml', 'a different accelerator from the one asked for'],
    ['fallback-forged.onnx', 'coreml', "a fallback reason in the worker's own words"],
    ['fallback-missing.onnx', 'coreml', 'the CPU in place of an accelerator with no reason'],
    ['fallback-other.onnx', 'coreml', 'a reason naming another accelerator'],
    ['fallback-spare.onnx', null, 'a reason when no accelerator was asked for'],
  ] as Array<[string, Provider | null, string]>)(
    '%s with accelerator %s: refused (%s)',
    async (name, accelerator) => {
      await expect(
        runUpscale(raster(16, 16), 2, { ...modelNamed(name), accelerator }),
      ).rejects.toThrow('The upscale worker gave an invalid answer.');
    },
  );

  it('keeps a fallback reason only cleaned: no control characters, at most 200 characters', async () => {
    const out = await runUpscale(raster(16, 16), 2, {
      ...modelNamed('fallback-dirty.onnx'),
      accelerator: 'coreml',
    });
    const text = out.params['provider_fallback'] as string;
    expect(text.startsWith('coreml did not open the model: bad[31mred')).toBe(true);
    expect(text).toHaveLength(200);
    // eslint-disable-next-line no-control-regex
    expect(text).not.toMatch(/[\u0000-\u001f\u2028]/);
    expect(out.params['provider']).toBe('cpu');
  });

  it('a cancel that comes after the worker has answered keeps nothing', async () => {
    const controller = new AbortController();
    await expect(
      runUpscale(raster(16, 16), 2, config(), {
        signal: controller.signal,
        // the last call, once every tile is done: the answer is on its way or already here
        onTile: (done, total) => {
          if (done === total) controller.abort();
        },
      }),
    ).rejects.toBeInstanceOf(TaskCancelled);
    expect(leftovers()).toEqual([]);
  });

  it('a crash after most of the time is spent fails the image: the retry gets no second deadline', async () => {
    const err = await runUpscale(raster(16, 16), 2, {
      ...modelNamed('slowcrash.onnx'),
      deadlineMs: 800,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProcError);
  });

  it('an answer that is not what was asked is refused', async () => {
    await expect(runUpscale(raster(16, 16), 2, modelNamed('bad.onnx'))).rejects.toThrow(
      'The upscale worker gave an invalid answer.',
    );
  });
});

describe('calibrate and the step', () => {
  it('measures a tile, or says why it cannot', async () => {
    const ok = await calibrate(config());
    expect(ok).toMatchObject({ status: 'success', provider: 'cpu' });
    expect(await calibrate(config({ modelFile: null }))).toEqual({
      status: 'skipped',
      reason: REASONS.model_missing,
    });
    const bad = config({ modelSha256: 'f'.repeat(64) });
    expect(await calibrate(bad)).toEqual({ status: 'skipped', reason: REASONS.model_mismatch });
    expect(await calibrate(bad)).toEqual({ status: 'skipped', reason: REASONS.model_mismatch }); // no worker now
  });

  it('refuses a calibration answer with a reason or a provider it did not ask for', async () => {
    const named = (name: string) => {
      const file = path.join(temp, name);
      writeFileSync(file, 'x');
      return config({ entry: fake, modelFile: file });
    };
    await expect(calibrate(named('reason.onnx'))).rejects.toThrow('invalid answer');
    await expect(calibrate(named('provider.onnx'))).rejects.toThrow('invalid answer');
    expect(await calibrate(named('fine.onnx'))).toEqual({
      status: 'success',
      seconds_per_tile: 1,
      provider: 'cpu',
    });
  });

  it('sizes the memory cap from the input, the scale, the alpha and the provider', () => {
    const MiB = 2 ** 20;
    expect(upscaleMemoryBytes(100, 100, 2, 3, null)).toBe(256 * MiB + 30_000 + 240_000);
    expect(upscaleMemoryBytes(1414, 1414, 4, 4, 'coreml')).toBeGreaterThan(
      upscaleMemoryBytes(1414, 1414, 4, 4, 'cpu'),
    );
    expect(existsSync(entry)).toBe(true);
  });
});
