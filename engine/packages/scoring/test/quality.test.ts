// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkLowContrast,
  computePsnr,
  computeSsim,
  estimateNoiseLevel,
  validateQuality,
  type Rgb8,
} from '../src/quality.js';

interface Case {
  kind: string;
  a: { w: number; h: number; data: string };
  b: { w: number; h: number; data: string };
  expect: ReturnType<typeof validateQuality>;
}

const cases = JSON.parse(
  readFileSync(new URL('./data/quality-vectors.json', import.meta.url), 'utf8'),
) as Case[];
const toImage = (x: Case['a']): Rgb8 => ({
  width: x.w,
  height: x.h,
  channels: 3,
  data: new Uint8Array(Buffer.from(x.data, 'base64')),
});

describe('quality metrics against scikit-image', () => {
  it.each(cases.map((c, i) => [`${i} ${c.kind} ${c.a.w}x${c.a.h}`, c] as const))(
    '%s',
    (_name, c) => {
      const got = validateQuality(toImage(c.a), toImage(c.b));
      expect(got.ssim).toBeCloseTo(c.expect.ssim, 5);
      expect(got.psnr_infinite).toBe(c.expect.psnr_infinite);
      if (c.expect.psnr !== null) expect(got.psnr as number).toBeCloseTo(c.expect.psnr, 3);
      // a smooth image's detail band is rounding dust, whose count differs between implementations: class S
      const digits = c.kind === 'blur' ? 1 : 3;
      expect(got.noise_original).toBeCloseTo(c.expect.noise_original, c.kind === 'blur' ? 1 : 3);
      expect(got.noise_processed).toBeCloseTo(c.expect.noise_processed, digits);
      expect(got.low_contrast).toBe(c.expect.low_contrast);
      expect(got.passed).toBe(c.expect.passed);
      expect(got.failures).toEqual(c.expect.failures);
    },
  );

  it('handles tiny images and grey input', () => {
    const tiny: Rgb8 = { width: 3, height: 2, channels: 1, data: new Uint8Array(6).fill(9) };
    expect(computeSsim(tiny, tiny)).toBe(1);
    expect(estimateNoiseLevel(tiny)).toBe(0);
    expect(computePsnr(tiny, tiny)).toBe(Number.POSITIVE_INFINITY);
    const flat: Rgb8 = {
      width: 8,
      height: 8,
      channels: 4,
      data: new Uint8Array(8 * 8 * 4).fill(40),
    };
    expect(estimateNoiseLevel(flat)).toBeCloseTo(0, 6);
    expect(checkLowContrast(flat)).toBe(true);
  });
});
