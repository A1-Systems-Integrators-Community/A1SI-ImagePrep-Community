// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Film grain against the reference output (class R, docs/reference/testing.md, "Conformance classes"): the engine's
// seeded stream is its own (a new seeded baseline), so no pixel is compared. What must equal the reference
// film_grain is the distribution of the noise it adds: its mean and standard deviation per channel, whether the three
// channels share it (black and white film) and how coarse it is (the correlation of neighbouring pixels), plus the
// untouched alpha. Cases and expected images: engine/conformance/grain (frozen data).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { createRng, filmGrain, pilBilinearGrey, type Raster } from '../src/index.js';

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../conformance/grain',
);
const spec = JSON.parse(readFileSync(path.join(root, 'cases.json'), 'utf8')) as {
  cases: { id: string; input: string; intensity: number; size: number; colour: boolean }[];
  resizes: { id: string; width: number; height: number }[];
};

async function load(file: string): Promise<Raster> {
  const { data, info } = await sharp(readFileSync(file))
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    width: info.width,
    height: info.height,
    channels: info.channels as 3 | 4,
    depth: 8,
    data: new Uint8Array(data),
  } as Raster;
}

interface Noise {
  mean: number[];
  std: number[];
  /** Correlation of the grain of horizontal neighbours, per channel. */
  lag1: number[];
  /** Correlation of the grain between channel 0 and 1 (1 for black and white film). */
  channels: number;
}

/** Statistics of `out - input` over the colour channels. */
function noise(input: Raster, out: Raster): Noise {
  const n = input.width * input.height;
  const c = input.channels;
  const d = (i: number, k: number) =>
    (out.data[i * c + k] as number) - (input.data[i * c + k] as number);
  const mean = [0, 0, 0];
  const sq = [0, 0, 0];
  for (let i = 0; i < n; i++)
    for (let k = 0; k < 3; k++) {
      const v = d(i, k);
      mean[k]! += v;
      sq[k]! += v * v;
    }
  const m = mean.map((s) => s / n);
  const std = sq.map((s, k) => Math.sqrt(Math.max(0, s / n - m[k]! ** 2)));
  const corr = (a: (i: number) => number, b: (i: number) => number, pairs: [number, number][]) => {
    let ab = 0;
    let aa = 0;
    let bb = 0;
    let ma = 0;
    let mb = 0;
    for (const [i, j] of pairs) {
      ma += a(i);
      mb += b(j);
    }
    ma /= pairs.length;
    mb /= pairs.length;
    for (const [i, j] of pairs) {
      ab += (a(i) - ma) * (b(j) - mb);
      aa += (a(i) - ma) ** 2;
      bb += (b(j) - mb) ** 2;
    }
    return aa === 0 || bb === 0 ? 0 : ab / Math.sqrt(aa * bb);
  };
  const horizontal: [number, number][] = [];
  const same: [number, number][] = [];
  for (let y = 0; y < input.height; y++)
    for (let x = 0; x < input.width; x++) {
      const i = y * input.width + x;
      same.push([i, i]);
      if (x + 1 < input.width) horizontal.push([i, i + 1]);
    }
  return {
    mean: m,
    std,
    lag1: [0, 1, 2].map((k) =>
      corr(
        (i) => d(i, k),
        (i) => d(i, k),
        horizontal,
      ),
    ),
    channels: corr(
      (i) => d(i, 0),
      (i) => d(i, 1),
      same,
    ),
  };
}

describe('film grain equals the reference in distribution (class R)', () => {
  it('has cases', () => expect(spec.cases.length).toBeGreaterThanOrEqual(7));

  it.each(spec.cases.map((c) => [c.id, c] as const))('%s', async (_id, c) => {
    const input = await load(path.join(root, c.input));
    const expected = await load(path.join(root, 'expected', `${c.id}.png`));
    const out = await filmGrain(input, createRng('x'), c.intensity, c.size, c.colour);
    expect([out.width, out.height, out.channels]).toEqual([
      expected.width,
      expected.height,
      expected.channels,
    ]);
    if (c.intensity === 0) {
      expect(
        Buffer.from(out.data as Uint8Array).equals(Buffer.from(expected.data as Uint8Array)),
      ).toBe(true);
      return;
    }
    if (input.channels === 4) {
      // the alpha is never touched
      for (let i = 0; i < input.width * input.height; i++)
        expect(out.data[i * 4 + 3]).toBe(input.data[i * 4 + 3]);
    }
    const want = noise(input, expected);
    const got = noise(input, out);
    const n = input.width * input.height;
    for (let k = 0; k < 3; k++) {
      // The means of two draws differ by chance: five standard errors of their difference, the errors taken for the
      // grain's own correlation (n x (1 - r) / (1 + r) independent samples). A bias of a level or two still fails.
      const r = Math.max(0, want.lag1[k]!);
      const se = want.std[k]! / Math.sqrt((n * (1 - r)) / (1 + r));
      expect(Math.abs(got.mean[k]! - want.mean[k]!), `mean ${k}`).toBeLessThan(5 * Math.SQRT2 * se);
      expect(got.std[k]! / want.std[k]!, `std ${k}`).toBeGreaterThan(0.92);
      expect(got.std[k]! / want.std[k]!, `std ${k}`).toBeLessThan(1.08);
      expect(Math.abs(got.lag1[k]! - want.lag1[k]!), `lag1 ${k}`).toBeLessThan(0.08);
    }
    expect(Math.abs(got.channels - want.channels), 'channel correlation').toBeLessThan(0.1);
  });
});

describe("the coarse grain's enlargement is the reference bilinear resize, exactly", () => {
  it.each(spec.resizes.map((c) => [c.id, c] as const))('%s', async (_id, c) => {
    const input = await load(path.join(root, 'expected', `${c.id}.in.png`));
    const expected = await load(path.join(root, 'expected', `${c.id}.png`));
    const grey = (r: Raster) =>
      Uint8Array.from({ length: r.width * r.height }, (_, i) => r.data[i * r.channels]!);
    const out = pilBilinearGrey(grey(input), input.width, input.height, c.width, c.height);
    expect([expected.width, expected.height]).toEqual([c.width, c.height]);
    expect(Buffer.from(out).equals(Buffer.from(grey(expected)))).toBe(true);
  });
});
