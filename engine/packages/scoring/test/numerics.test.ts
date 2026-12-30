// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it } from 'vitest';
import { canny, gaussianKernel, gaussianKsize, grayCv, grayPil } from '../src/filters.js';
import {
  clamp,
  mean,
  median,
  percentile,
  polyfitLine,
  reflect,
  reflect101,
  sigmoidScore,
  std,
} from '../src/numeric.js';
import { clahe } from '../src/color.js';

describe('the array statistics', () => {
  it('computes the statistics of small cases', () => {
    expect(mean([1, 2, 3, 4])).toBe(2.5);
    expect(std([2, 4, 4, 4, 5, 5, 7, 9])).toBe(2);
    expect(percentile([1, 2, 3, 4, 5], 90)).toBeCloseTo(4.6, 12);
    expect(percentile(new Int16Array([10, 0, 5]), 50)).toBe(5);
    expect(percentile([], 50)).toBeNaN();
    expect(median([5, 1, 3, 2])).toBe(2.5);
    const { slope, intercept } = polyfitLine([1, 3, 5, 7]);
    expect(slope).toBeCloseTo(2, 12);
    expect(intercept).toBeCloseTo(1, 12);
    expect(polyfitLine([4]).slope).toBe(0);
  });

  it('extends borders by the two reflections', () => {
    expect([-1, 0, 4, 5, 9].map((i) => reflect(i, 5))).toEqual([0, 0, 4, 4, 0]);
    expect([-1, 0, 4, 5, 8].map((i) => reflect101(i, 5))).toEqual([1, 0, 4, 3, 0]);
    expect(reflect(3, 1)).toBe(0);
    expect(reflect101(3, 1)).toBe(0);
    expect(clamp(5, 0, 3)).toBe(3);
    expect(clamp(-1, 0, 3)).toBe(0);
  });

  it('maps a measurement to a score and reads NaN as the high end', () => {
    expect(sigmoidScore(0.5, 0.5, 4)).toBeCloseTo(0.475, 12);
    expect(sigmoidScore(100, 0, 1, 0.1, 0.9, true)).toBeCloseTo(0.1, 6);
    expect(sigmoidScore(Number.NaN, 0, 1, 0.1, 0.9)).toBeCloseTo(0.9, 6);
  });
});

describe('the OpenCV calls', () => {
  it('builds the Gaussian kernel and its size as OpenCV does', () => {
    const k = gaussianKernel(5, 1);
    expect(k.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 14);
    expect(k[2]).toBeCloseTo(0.4026, 4);
    expect(gaussianKsize(1, false)).toBe(9);
    expect(gaussianKsize(1, true)).toBe(7);
    expect(gaussianKsize(0.5, false)).toBe(5);
  });

  it('converts colour to grey with the two integer formulas', () => {
    expect(grayCv(255, 255, 255)).toBe(255);
    expect(grayPil(255, 255, 255)).toBe(255);
    expect(grayCv(255, 0, 0)).toBe(76);
    expect(grayPil(0, 255, 0)).toBe(150);
  });

  it('finds the edge of a step and joins weak pixels to strong ones', () => {
    const w = 24;
    const h = 16;
    const gray = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 12; x < w; x++) gray[y * w + x] = 200;
    const edges = canny(gray, w, h, 80, 160);
    expect(edges[8 * w + 11] === 255 || edges[8 * w + 12] === 255).toBe(true);
    expect(edges[8 * w + 3]).toBe(0);
    // a slanted and a vertical ramp exercise every sector of the non-maximum suppression
    const ramp = new Uint8Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        ramp[y * w + x] = Math.min(255, Math.abs(x - y) * 30 + (x > y ? 60 : 0));
    expect(canny(ramp, w, h, 40, 100).some((v) => v === 255)).toBe(true);
    const horizontal = new Uint8Array(w * h);
    for (let y = 8; y < h; y++) horizontal.fill(220, y * w, (y + 1) * w);
    expect(canny(horizontal, w, h, 80, 160).some((v) => v === 255)).toBe(true);
    expect(canny(new Uint8Array(w * h).fill(90), w, h, 80, 160).every((v) => v === 0)).toBe(true);
  });

  it('applies CLAHE to a plane, also when the grid does not divide it', () => {
    const w = 37;
    const h = 29;
    const plane = Uint8Array.from({ length: w * h }, (_, i) => 100 + ((i * 13) % 17));
    const out = clahe(plane, w, h, 2, 8);
    expect(out).toHaveLength(w * h);
    const flat = clahe(new Uint8Array(64 * 64).fill(50), 64, 64, 2, 8);
    expect(new Set(flat).size).toBe(1);
    expect(clahe(plane, w, h, 0, 4)).toHaveLength(w * h);
  });

  it('pads BOTH sides when only one is not divisible by the grid, as OpenCV 5.1 does (a whole extra tile)', () => {
    // 12 x 10 on a 4 x 4 grid: 12 divides, 10 does not; OpenCV pads the width by 4 too. Output of
    // OpenCV's createCLAHE(clipLimit=3.0, tileGridSize=(4, 4)).apply, recorded 2026-12-11.
    // prettier-ignore
    const expected = [
      21, 64, 106, 122, 160, 202, 255, 16, 53, 96, 149, 165, 191, 234, 42, 74, 96, 128, 191, 223, 244, 21, 85, 122,
      146, 166, 208, 248, 35, 62, 99, 141, 186, 215, 255, 38, 74, 106, 149, 167, 207, 242, 32, 58, 106, 149, 202, 220,
      238, 24, 85, 111, 131, 160, 216, 255, 33, 75, 146, 180, 191, 212, 255, 35, 74, 97, 132, 180, 232, 13, 60, 99, 128,
      160, 202, 220, 5, 40, 85, 112, 160, 202, 255, 18, 42, 85, 146, 174, 198, 230, 35, 67, 94, 129, 191, 226, 252, 21,
      68, 107, 145, 172, 212, 254, 38, 67, 110, 152, 191, 212, 255, 32, 74, 101, 138, 175, 223, 255, 42, 74,
    ];
    const plane = Uint8Array.from({ length: 120 }, (_, i) => (i * 37 + 7) % 256);
    const out = clahe(plane, 12, 10, 3.0, 4);
    let off = 0;
    for (let i = 0; i < 120; i++) if (Math.abs(out[i]! - expected[i]!) > 1) off++;
    expect(off).toBe(0);
  });
});
