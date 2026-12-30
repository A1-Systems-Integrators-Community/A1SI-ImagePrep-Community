// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The worker's handler in this process: its request check, Lanczos with a reason, model_failed, a cancel, calibrate.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { REASONS } from '../src/estimate.js';
import { createHandler, parseRequest, type UpscaleReply } from '../src/handler.js';
import type { OrtLike } from '../src/session.js';
import { noise, ort, tinyModel } from './helpers.js';

const tiny = tinyModel();
const work = mkdtempSync(path.join(os.tmpdir(), 'imageprep-upscale-h-'));
afterAll(() => {
  rmSync(tiny.dir, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
});

const model = { file: tiny.file, sha256: tiny.sha256 };
const base = (over: Record<string, unknown> = {}) => ({
  op: 'upscale',
  folder: work,
  input: 'in.raw',
  output: 'out.raw',
  width: 20,
  height: 10,
  channels: 3,
  scale: 2,
  model,
  accelerator: null,
  threads: 1,
  ...over,
});
const ctx = (
  signal = new AbortController().signal,
  progress: (v: unknown) => void = () => undefined,
) => ({
  signal,
  progress,
});
writeFileSync(path.join(work, 'in.raw'), noise(20, 10, 3));

/** onnxruntime with sessions that throw on run. */
const brokenOrt: OrtLike = {
  Tensor: ort.Tensor,
  InferenceSession: {
    create: async () => ({
      run: async () => {
        throw new Error('boom');
      },
      release: async () => undefined,
    }),
  },
};

describe('parseRequest', () => {
  it.each([
    ['no object', null],
    ['an unknown op', { op: 'shell' }],
    ['a name with a separator', base({ input: '../x' })],
    ['a hidden name', base({ output: '.x' })],
    ['a scale of 5', base({ scale: 5 })],
    ['a fractional width', base({ width: 1.5 })],
    ['two channels', base({ channels: 2 })],
    ['an unknown provider', base({ accelerator: 'cuda' })],
    ['a model hash that is not hex', base({ model: { file: 'm', sha256: 'x' } })],
    ['a model that is not an object', base({ model: 'm' })],
    ['Lanczos with no reason code', base({ model: null })],
    ['Lanczos with an unknown code', base({ model: null, reason_code: 'slow', reason: 'x' })],
    ['an empty folder', base({ folder: '' })],
    ['calibrate with no threads', { op: 'calibrate', model, accelerator: null }],
  ])('refuses %s', (_n, payload) => {
    expect(() => parseRequest(payload)).toThrow('bad request');
  });

  it('takes a Lanczos request with its reason', () => {
    expect(
      parseRequest(base({ model: null, reason_code: 'input_too_large', reason: 'big' })),
    ).toMatchObject({
      model: null,
      reason_code: 'input_too_large',
      reason: 'big',
    });
  });
});

describe('the handler', () => {
  it('shows DirectML every tile at one size, and the other providers the grid of the reference', async () => {
    writeFileSync(path.join(work, 'wide.raw'), noise(140, 130, 3));
    const sizes = async (accelerator: 'dml' | 'coreml' | null) => {
      const seen: string[] = [];
      const watching: OrtLike = {
        Tensor: ort.Tensor,
        InferenceSession: {
          create: async () => ({
            run: async (feeds) => {
              const { dims } = feeds['input'] as { dims: readonly number[] };
              seen.push(`${dims[3]}x${dims[2]}`);
              return { output: { data: new Float32Array(dims[2]! * dims[3]! * 48), dims: [] } };
            },
            release: async () => undefined,
          }),
        },
      };
      await createHandler({ loadOrt: async () => watching })(
        base({ input: 'wide.raw', width: 140, height: 130, scale: 4, accelerator }),
        ctx(),
      );
      return seen;
    };
    expect(await sizes('dml')).toEqual(['140x130', '140x130', '140x130', '140x130']);
    const grid = ['138x130', '22x130', '138x12', '22x12'];
    expect([await sizes('coreml'), await sizes(null)]).toEqual([grid, grid]);
  });

  const handler = createHandler({ loadOrt: async () => ort });
  const output = () => new Uint8Array(readFileSync(path.join(work, 'out.raw')));

  it("does Lanczos when the host planned it, with the host's reason", async () => {
    const reply = (await handler(
      base({ model: null, reason_code: 'input_too_large', reason: REASONS.input_too_large }),
      ctx(),
    )) as UpscaleReply;
    expect(reply).toEqual({
      width: 40,
      height: 20,
      channels: 3,
      backend: 'lanczos',
      reason_code: 'input_too_large',
      reason: REASONS.input_too_large,
    });
    expect(output()).toHaveLength(40 * 20 * 3);
  });

  it('answers model_missing for a missing, mismatched or unloadable file, marked unusable', async () => {
    const junk = path.join(work, 'junk.onnx');
    writeFileSync(junk, 'junk');
    const { createHash } = await import('node:crypto');
    for (const [m, reason] of [
      [{ file: path.join(work, 'none.onnx'), sha256: tiny.sha256 }, REASONS.model_missing],
      [{ file: tiny.file, sha256: '0'.repeat(64) }, REASONS.model_mismatch],
      [
        { file: junk, sha256: createHash('sha256').update('junk').digest('hex') },
        REASONS.model_unloadable,
      ],
    ] as const) {
      expect(await handler(base({ model: m }), ctx())).toMatchObject({
        backend: 'lanczos',
        reason_code: 'model_missing',
        reason,
        model_unusable: true,
      });
    }
  });

  it('answers model_failed when inference throws', async () => {
    const reply = await createHandler({ loadOrt: async () => brokenOrt })(base(), ctx());
    expect(reply).toMatchObject({
      backend: 'lanczos',
      reason_code: 'model_failed',
      reason: REASONS.model_failed,
    });
    expect(reply).not.toHaveProperty('model_unusable');
  });

  it('throws a coded cancel, not Lanczos, when the job is cancelled between tiles', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(handler(base(), ctx(controller.signal))).rejects.toMatchObject({
      code: 'cancelled',
    });
  });

  it('refuses an input file that is not the raster it claims', async () => {
    await expect(handler(base({ width: 21 }), ctx())).rejects.toThrow(/not the raster it claims/);
  });

  it('reports progress as {done, total}', async () => {
    const seen: unknown[] = [];
    await handler(
      base(),
      ctx(undefined, (v) => seen.push(v)),
    );
    expect(seen).toEqual([
      { done: 0, total: 1 },
      { done: 1, total: 1 },
    ]);
  });

  it('calibrates: a timed figure, or skipped with the reason, and stops on a cancel', async () => {
    // Two tiles, and the computer slept an hour during the second
    const clock = [0, 500, 500, 3_600_900];
    const timed = createHandler({ loadOrt: async () => ort, now: () => clock.shift()! });
    expect(await timed({ op: 'calibrate', model, accelerator: null, threads: 1 }, ctx())).toEqual({
      status: 'success',
      seconds_per_tile: 0.5,
      provider: 'cpu',
    });
    expect(
      await handler(
        {
          op: 'calibrate',
          model: { ...model, sha256: 'a'.repeat(64) },
          accelerator: null,
          threads: 1,
        },
        ctx(),
      ),
    ).toEqual({ status: 'skipped', reason: REASONS.model_mismatch });
    const controller = new AbortController();
    controller.abort();
    await expect(
      handler({ op: 'calibrate', model, accelerator: null, threads: 1 }, ctx(controller.signal)),
    ).rejects.toThrow();
  });
});
