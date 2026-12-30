// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The worker's work, in this process, against the reference output (PyTorch's):
// the CPU within one level of it for the small network and for Real-ESRGAN x4plus itself, Lanczos down to x3 and
// the alpha channel within their classes, the accelerator's difference bounded (accepted.json U-01), and the tiles of
// one size that DirectML gets against the picture in one piece (U-05).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CLASS_LIMITS, compareRasters, decodeImage } from '@imageprep/testkit';
import { createHandler, type UpscaleReply } from '../src/handler.js';
import { MODEL_SHA256 } from '../src/model.js';
import { acceleratorFor, needsOneSize, openModel, type Provider } from '../src/session.js';
import { placeTile, tileTensor, upscaleTiles } from '../src/tiles.js';
import { limit, machine } from '../../../test/machine.mjs';
import {
  against,
  fixtures,
  ort,
  pixels,
  realModelFile,
  reference,
  rgba,
  tinyModel,
} from './helpers.js';

const tiny = tinyModel();
const work = mkdtempSync(path.join(os.tmpdir(), 'imageprep-upscale-ref-'));
afterAll(() => {
  rmSync(tiny.dir, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
});

const handler = createHandler({ loadOrt: async () => ort });
const ctx = () => ({ signal: new AbortController().signal, progress: () => undefined });

async function run(
  input: string,
  channels: 3 | 4,
  scale: 2 | 3 | 4,
  model: { file: string; sha256: string },
  accelerator: Provider | null = null,
) {
  const src = pixels(input, channels);
  writeFileSync(path.join(work, 'in.raw'), src.data);
  const reply = (await handler(
    {
      op: 'upscale',
      folder: work,
      input: 'in.raw',
      output: 'out.raw',
      width: src.width,
      height: src.height,
      channels,
      scale,
      model,
      accelerator,
      threads: 2,
    },
    ctx(),
  )) as UpscaleReply;
  const data = new Uint8Array(readFileSync(path.join(work, 'out.raw')));
  return { reply, data };
}

describe('against the reference output', () => {
  it('x4 of four tiles with the small network: within one level of the reference on the CPU', async () => {
    const { reply, data } = await run('in-rgb', 3, 4, tiny);
    expect(reply).toMatchObject({
      backend: 'realesrgan',
      tiles: 4,
      provider: 'cpu',
      width: 528,
      height: 520,
    });
    expect(reference.cases['tiny-rgb-x4']).toEqual({ tiles: 4, backend: 'realesrgan' });
    const m = against('tiny-rgb-x4', 528, 520, data, 3);
    expect(m.maxAbs).toBeLessThanOrEqual(1);
  });

  it('x3 is the x4 resized down with Lanczos: class P', async () => {
    const { reply, data } = await run('in-rgb', 3, 3, tiny);
    expect([reply.width, reply.height]).toEqual([396, 390]);
    const m = against('tiny-rgb-x3', 396, 390, data, 3);
    const p = CLASS_LIMITS.P;
    expect(m.meanAbs).toBeLessThanOrEqual(p.meanAbs);
    expect(m.maxAbs).toBeLessThanOrEqual(p.maxAbs);
    expect(m.ssim).toBeGreaterThanOrEqual(p.ssim);
  });

  it("U-03: keeps the alpha channel, resampled as pixels' enlargement does (class V)", async () => {
    const { reply, data } = await run('in-rgba', 4, 2, tiny);
    expect(reply).toMatchObject({
      channels: 4,
      width: 80,
      height: 60,
      tiles: 1,
      seconds_per_tile: null,
    });
    const m = against('tiny-rgba-x2', 80, 60, data, 4);
    expect(m.meanAbs).toBeLessThanOrEqual(CLASS_LIMITS.V.meanAbs);
    expect(m.ssim).toBeGreaterThanOrEqual(CLASS_LIMITS.V.ssim);
  });

  describe.skipIf(!machine.large)('Real-ESRGAN x4plus itself', () => {
    const real = () => ({ file: realModelFile(), sha256: MODEL_SHA256 });

    /** The case on the CPU, `tiled` as DirectML gets it (every tile at one size) or as one tile, once for both tests. */
    const onCpu = (tiled: boolean) => {
      const src = pixels('in-rgb', 3);
      const { width, height } = src;
      const seen = async () => {
        const session = await openModel(realModelFile(), { accelerator: null, threads: 2, ort });
        try {
          if (tiled)
            return (await upscaleTiles(src.data, width, height, 3, session.run, { oneSize: true }))
              .rgb;
          const own = { x0: 0, y0: 0, x1: width, y1: height };
          const all = { ...own, px0: 0, py0: 0, px1: width, py1: height };
          const { data } = tileTensor(src.data, width, 3, all);
          const rgb = new Uint8Array(width * height * 16 * 3);
          placeTile(rgb, width * 4, await session.run(data, height, width), all);
          return rgb;
        } finally {
          await session.release();
        }
      };
      return seen().then((rgb) => rgba(width * 4, height * 4, rgb, 3));
    };
    let oneSize: ReturnType<typeof onCpu> | undefined;
    const oneSizeOnCpu = () => (oneSize ??= onCpu(true));

    it(
      'on the CPU: within one level of the reference',
      async () => {
        const { reply, data } = await run('in-rgb', 3, 4, real());
        expect(reply).toMatchObject({ backend: 'realesrgan', tiles: 4, provider: 'cpu' });
        const m = against('real-rgb-x4', 528, 520, data, 3);
        expect(m.maxAbs).toBeLessThanOrEqual(1);
      },
      // About one interior tile of the 67 MB network: 2 to 3 s here, several times that on a two-core runner
      limit(120_000),
    );

    it(
      'U-05: shown at one size, the tiles give the picture the network makes in one piece',
      async () => {
        const tiled = await oneSizeOnCpu();
        expect(compareRasters(tiled, await onCpu(false)).maxAbs).toBeLessThanOrEqual(1);
        // The reference has a seam here: its last tiles, 14 px wide and 12 px high, see too little of the picture
        const reference = decodeImage(
          new Uint8Array(readFileSync(path.join(fixtures, 'real-rgb-x4.png'))),
        );
        const far = { inside: 0, atTheEdge: 0 };
        for (let i = 0; i < tiled.data.length; i++) {
          if (Math.abs(tiled.data[i]! - reference.data[i]!) <= 8) continue;
          const [x, y] = [(i >> 2) % 528, Math.floor((i >> 2) / 528)];
          far[x < 118 * 4 && y < 118 * 4 ? 'inside' : 'atTheEdge']++;
        }
        expect(far.inside).toBe(0);
        expect(far.atTheEdge).toBeGreaterThan(0);
        expect(compareRasters(tiled, reference).meanAbs).toBeLessThanOrEqual(0.5);
      },
      limit(120_000),
    );

    it(
      "U-01: on this computer's accelerator the difference stays inside its accepted bound",
      async () => {
        const { reply, data } = await run('in-rgb', 3, 4, real(), acceleratorFor(process.platform));
        expect(reply.provider).toBe(machine.accelerator ?? 'cpu');
        const m = needsOneSize(reply.provider!)
          ? compareRasters(rgba(528, 520, data, 3), await oneSizeOnCpu()) // the same tiles, so the arithmetic alone
          : against('real-rgb-x4', 528, 520, data, 3);
        if (reply.provider === 'cpu') {
          expect(m.maxAbs).toBeLessThanOrEqual(1);
        } else {
          // CoreML computes in float16 on the GPU and Neural Engine (accepted.json U-01)
          expect(m.maxAbs).toBeLessThanOrEqual(8);
          expect(m.meanAbs).toBeLessThanOrEqual(0.5);
        }
      },
      // The accelerator compiles the network for each new tile shape first
      limit(240_000),
    );
  });
});
