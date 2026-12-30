// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Providers: CoreML on macOS and DirectML on Windows when they take the model, the CPU when they do not (at open or on
// a tile), and the reason recorded. The fake runtime drives the fallbacks; the real one shows what this OS does.
import { afterAll, describe, expect, it } from 'vitest';
import { rmSync } from 'node:fs';
import {
  acceleratorFor,
  acceleratorForSize,
  needsOneSize,
  openModel,
  type OrtLike,
  type SessionLike,
} from '../src/session.js';
import { limit, machine } from '../../../test/machine.mjs';
import { ort, tinyModel } from './helpers.js';

const model = tinyModel();
afterAll(() => rmSync(model.dir, { recursive: true, force: true }));

interface FakeOptions {
  failOpen?: string[];
  failRun?: string[];
  output?: unknown;
}

/** A runtime whose sessions record their provider and fail where told. */
function fakeOrt(options: FakeOptions = {}) {
  const created: Array<Record<string, unknown>> = [];
  const released: string[] = [];
  const runtime: OrtLike = {
    InferenceSession: {
      create: async (_m, opts) => {
        created.push(opts);
        const provider = (opts['executionProviders'] as string[])[0]!;
        if (options.failOpen?.includes(provider))
          throw new Error(`no ${provider} here\nsecond line`);
        const session: SessionLike = {
          run: async (feeds) => {
            if (options.failRun?.includes(provider)) throw new Error(`${provider} broke`);
            const t = feeds['input'] as { data: Float32Array };
            return {
              output: { data: options.output ?? new Float32Array(t.data.length * 16), dims: [] },
            };
          },
          release: async () => {
            released.push(provider);
          },
        };
        return session;
      },
    },
    Tensor: class {
      constructor(
        readonly type: string,
        readonly data: Float32Array,
        readonly dims: readonly number[],
      ) {}
    } as unknown as OrtLike['Tensor'],
  };
  return { runtime, created, released };
}

describe('providers', () => {
  it('names the accelerator of each OS', () => {
    expect(acceleratorFor('darwin')).toBe('coreml');
    expect(acceleratorFor('win32')).toBe('dml');
    expect(acceleratorFor('linux')).toBeNull();
  });

  it('gives DirectML no narrow tile: one size for all, and no picture too small to have it', () => {
    expect([needsOneSize('dml'), needsOneSize('coreml'), needsOneSize('cpu')]).toEqual([
      true,
      false,
      false,
    ]);
    expect(acceleratorForSize('dml', 64, 5000)).toBe('dml');
    expect(acceleratorForSize('dml', 63, 5000)).toBeNull();
    expect(acceleratorForSize('dml', 5000, 32)).toBeNull();
    expect(acceleratorForSize('coreml', 1, 1)).toBe('coreml');
    expect(acceleratorForSize(null, 5000, 5000)).toBeNull();
  });

  it('opens the accelerator first, with the CPU behind it, and DirectML with its two settings', async () => {
    for (const accelerator of ['coreml', 'dml'] as const) {
      const { runtime, created } = fakeOrt();
      const s = await openModel(model.bytes, { accelerator, threads: 3, ort: runtime });
      expect(s.provider()).toBe(accelerator);
      expect(s.fallbackReason()).toBeNull();
      expect(created[0]).toMatchObject({
        executionProviders: [accelerator, 'cpu'],
        intraOpNumThreads: 3,
      });
      if (accelerator === 'dml') {
        expect(created[0]).toMatchObject({ enableMemPattern: false, executionMode: 'sequential' });
      }
    }
  });

  it('falls back to the CPU when the accelerator does not open the model, and says why', async () => {
    const { runtime, created } = fakeOrt({ failOpen: ['dml'] });
    const s = await openModel(model.bytes, { accelerator: 'dml', threads: 2, ort: runtime });
    expect(s.provider()).toBe('cpu');
    expect(s.fallbackReason()).toBe('dml did not open the model: no dml here');
    expect(created.map((c) => c['executionProviders'])).toEqual([['dml', 'cpu'], ['cpu']]);
  });

  it('runs a tile again on a new CPU session when the accelerator fails on it, and stays there', async () => {
    const { runtime, created, released } = fakeOrt({ failRun: ['coreml'] });
    const s = await openModel(model.bytes, { accelerator: 'coreml', threads: 2, ort: runtime });
    const out = await s.run(new Float32Array(3 * 2 * 2), 2, 2);
    expect(out).toHaveLength(3 * 8 * 8);
    expect([s.provider(), s.fallbackReason()]).toEqual([
      'cpu',
      'coreml failed on a tile: coreml broke',
    ]);
    expect(released).toEqual(['coreml']);
    await s.run(new Float32Array(12), 2, 2);
    expect(created).toHaveLength(2);
    await s.release();
    expect(released).toEqual(['coreml', 'cpu']);
  });

  it('throws when the CPU itself fails, or gives no float32 output', async () => {
    await expect(
      openModel(model.bytes, {
        accelerator: null,
        threads: 1,
        ort: fakeOrt({ failOpen: ['cpu'] }).runtime,
      }),
    ).rejects.toThrow(/no cpu here/);
    const s = await openModel(model.bytes, {
      accelerator: null,
      threads: 1,
      ort: fakeOrt({ output: [1, 2] }).runtime,
    });
    await expect(s.run(new Float32Array(12), 2, 2)).rejects.toThrow(/no float32 output/);
  });

  it(
    "finds this computer's accelerator",
    async () => {
      const accelerator = acceleratorFor(process.platform);
      const s = await openModel(model.file, { accelerator, threads: 2, ort });
      const out = await s.run(new Float32Array(3 * 64 * 64).fill(0.5), 64, 64);
      expect(out).toHaveLength(3 * 256 * 256);
      expect(s.provider()).toBe(machine.accelerator ?? 'cpu');
      // A computer without one that the system could have (no GPU, or no Direct3D 12): the CPU ran, and the reason says so
      if (machine.accelerator === accelerator) expect(s.fallbackReason()).toBeNull();
      else expect(s.fallbackReason()).toMatch(new RegExp(`^${accelerator} `));
      await s.release();
      // DirectML compiles the network for the tile's size first
    },
    limit(60_000),
  );
});
