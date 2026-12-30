// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import type { Image8 } from '../src/image8.js';
import {
  deconvolutionSharpen,
  deconvolutionStep,
  gaussianPsf1d,
  registerScoringSteps,
  WEIGHT_CACHE_BYTES,
  WeightCache,
  weightCacheBytes,
} from '../src/deconvolution.js';
import { limit } from '../../../test/machine.mjs';

const dir = new URL('./golden/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', dir), 'utf8')) as {
  steps: Record<
    string,
    { rgba: boolean; sigma?: number; method?: string; iterations?: number; tile?: number }
  >;
};

async function load(name: string): Promise<Image8> {
  const { data, info } = await sharp(readFileSync(new URL(name, dir)))
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    width: info.width,
    height: info.height,
    channels: info.channels as 3 | 4,
    data: new Uint8Array(data),
  };
}

function diff(a: Image8, b: Image8): { mean: number; max: number; alpha: number } {
  let sum = 0;
  let max = 0;
  let alpha = 0;
  let n = 0;
  for (let i = 0; i < a.data.length; i++) {
    const d = Math.abs((a.data[i] as number) - (b.data[i] as number));
    if (a.channels === 4 && i % 4 === 3) alpha = Math.max(alpha, d);
    else {
      sum += d;
      n++;
      max = Math.max(max, d);
    }
  }
  return { mean: sum / n, max, alpha };
}

/** The top-left `width` x `height` pixels of `img`. */
function sub(img: Image8, width: number, height: number): Image8 {
  const k = img.channels;
  const data = new Uint8Array(width * height * k);
  for (let y = 0; y < height; y++)
    data.set(img.data.subarray(y * img.width * k, (y * img.width + width) * k), y * width * k);
  return { width, height, channels: k, data };
}

// `deconv_rl_s4_tiled` (30 iterations through the FFT on 12 tiles a channel) took 23 s under coverage on CI. A tile
// reads nothing past its margin (twice the PSF length), so the top two tiles plus that margin give the same bytes as
// the full image there: one seam, and a tile with margins on both sides, against the same stored golden. The crop
// still runs six blocks (the margin makes partial neighbours) through 30 FFT iterations: about 5 s under coverage on a
// laptop, so it keeps an explicit 60 s timeout for the slower runners.
const CROPPED: Record<string, { cols: number; rows: number }> = {
  deconv_rl_s4_tiled: { cols: 2, rows: 1 },
};

describe('deconvolution sharpening against the reference output (Wiener and Richardson-Lucy)', () => {
  for (const [key, spec] of Object.entries(manifest.steps)) {
    if (!key.startsWith('deconv_')) continue;
    it(
      `${key}`,
      async () => {
        let input = await load(spec.rgba ? 'input_rgba.png' : 'input.png');
        let want = await load(`${key}.png`);
        const crop = CROPPED[key];
        let keep: { width: number; height: number } | null = null;
        if (crop && spec.tile && spec.sigma) {
          const margin = 2 * gaussianPsf1d(spec.sigma).length;
          keep = { width: crop.cols * spec.tile, height: crop.rows * spec.tile };
          input = sub(input, keep.width + margin, keep.height + margin);
          want = sub(want, keep.width, keep.height);
        }
        const alpha =
          input.channels === 4 ? Uint8Array.from(input.data).filter((_, i) => i % 4 === 3) : null;
        const got = deconvolutionSharpen(input, {
          sigma: spec.sigma,
          method: spec.method,
          iterations: spec.iterations,
          tile: spec.tile,
        });
        const d = diff(keep ? sub(got, keep.width, keep.height) : got, want);
        expect(d.mean).toBeLessThanOrEqual(0.05);
        expect(d.max).toBeLessThanOrEqual(2);
        if (alpha) expect(Uint8Array.from(got.data).filter((_, i) => i % 4 === 3)).toEqual(alpha);
      },
      CROPPED[key] ? limit(60_000) : undefined,
    );
  }

  it('holds at most WEIGHT_CACHE_BYTES of spectra in each cache', () => {
    const entry = (points: number) => ({
      re: new Float32Array(points),
      im: new Float32Array(points),
    });
    const cache = new WeightCache();
    const third = Math.floor(WEIGHT_CACHE_BYTES / 8 / 3); // a third of the cache
    cache.set('a', entry(third));
    cache.set('b', entry(third));
    cache.set('c', entry(third));
    expect(cache.bytes).toBe(3 * third * 8);
    cache.set('d', entry(third)); // would pass the bound: the cache is emptied first
    expect(cache.bytes).toBe(third * 8);
    expect(cache.get('a')).toBeUndefined();
    expect(cache.get('d')).toBeDefined();
    cache.set('huge', entry(WEIGHT_CACHE_BYTES / 8 + 1)); // over the bound alone: never kept
    expect(cache.get('huge')).toBeUndefined();
    expect(cache.bytes).toBe(0);
    // the step's own caches stay inside the bound after both methods ran
    expect(weightCacheBytes()).toBeLessThanOrEqual(2 * WEIGHT_CACHE_BYTES);
  });

  it('builds the PSF', () => {
    expect(gaussianPsf1d(2)).toHaveLength(13);
    expect(gaussianPsf1d(0.2)).toHaveLength(3);
    expect(gaussianPsf1d(2).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
  });

  it('convolves a wide PSF through the FFT as it does directly', async () => {
    // sigma 4.5 gives 27 taps (FFT path); compare with the same step at sigma 3.9 for sanity of range
    const input = await load('input.png');
    const wide = deconvolutionSharpen(input, { sigma: 4.5, method: 'rl', iterations: 3, tile: 80 });
    const narrow = deconvolutionSharpen(await load('input.png'), {
      sigma: 3.9,
      method: 'rl',
      iterations: 3,
      tile: 80,
    });
    expect(diff(wide, narrow).mean).toBeLessThan(8);
    expect(diff(wide, await load('input.png')).mean).toBeGreaterThan(0);
  });

  it('refuses an image smaller than its PSF and caps the iterations', async () => {
    const tiny: Image8 = { width: 6, height: 6, channels: 3, data: new Uint8Array(108).fill(90) };
    expect(() => deconvolutionSharpen(tiny, { sigma: 2 })).toThrow(/too small/);
    // the one live abort check is at the entry; the tile loops are synchronous and cannot be aborted from inside
    const aborted = AbortSignal.abort();
    expect(() => deconvolutionSharpen(tiny, { sigma: 2 }, { signal: aborted })).toThrow();
    // The cap needs an image the step changes: the old comparison of 99 against 30 on `input.png` held whatever the cap
    // was (the same bytes for 1 and for 99 iterations on that image, measured). This one is a blurred step edge, 64 x 48,
    // which each iteration sharpens a little more. It is also the small input that makes
    // the case cheap: the full-image version took 6.6 s on Linux and 11 s on a Windows runner.
    const edge: Image8 = { width: 64, height: 48, channels: 3, data: new Uint8Array(64 * 48 * 3) };
    for (let y = 0; y < 48; y++)
      for (let x = 0; x < 64; x++)
        for (let c = 0; c < 3; c++)
          edge.data[(y * 64 + x) * 3 + c] = Math.round(40 + 170 / (1 + Math.exp(-(x - 32) / 3)));
    // a step owns its input and changes it in place: each run gets its own copy
    const at = (iterations: number) =>
      Buffer.from(
        deconvolutionSharpen(
          { ...edge, data: Uint8Array.from(edge.data) },
          { method: 'rl', iterations },
        ).data,
      );
    expect(at(10).equals(at(30)), 'the step changes with the iterations it is given').toBe(false);
    expect(at(99).equals(at(30)), 'a hundred iterations are thirty').toBe(true);
  });

  it('registers as the pixels pipeline step', async () => {
    const names: string[] = [];
    registerScoringSteps((name, impl) => {
      names.push(name);
      expect(impl).toBe(deconvolutionStep);
    });
    expect(names).toEqual(['deconvolution_sharpen']);
    const out = await deconvolutionStep(await load('input.png'), {}, { sigma: 'x', method: 5 });
    expect(out.width).toBe(240);
  });
});
