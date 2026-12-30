// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it } from 'vitest';
import { Fft, fft1d, fft2Planes, planFor, unshiftedIndex } from '../src/fft.js';

function naive(re: number[], im: number[], inverse: boolean): [number[], number[]] {
  const n = re.length;
  const outRe: number[] = [];
  const outIm: number[] = [];
  const sign = inverse ? 1 : -1;
  for (let k = 0; k < n; k++) {
    let sr = 0;
    let si = 0;
    for (let j = 0; j < n; j++) {
      const a = (sign * 2 * Math.PI * ((j * k) % n)) / n;
      sr += (re[j] as number) * Math.cos(a) - (im[j] as number) * Math.sin(a);
      si += (re[j] as number) * Math.sin(a) + (im[j] as number) * Math.cos(a);
    }
    outRe.push(inverse ? sr / n : sr);
    outIm.push(inverse ? si / n : si);
  }
  return [outRe, outIm];
}

function signal(n: number): [number[], number[]] {
  const re = Array.from({ length: n }, (_, i) => Math.sin(i * 0.7) + (i % 5) * 0.3);
  const im = Array.from({ length: n }, (_, i) => Math.cos(i * 1.3) - (i % 3) * 0.2);
  return [re, im];
}

describe('1-D transforms', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 16, 17, 19, 30, 64, 97, 100, 128, 210, 243, 509])(
    'length %i equals the definition, forward and inverse',
    (n) => {
      const [re, im] = signal(n);
      for (const inverse of [false, true]) {
        const a = Float64Array.from(re);
        const b = Float64Array.from(im);
        fft1d(a, b, inverse);
        const [er, ei] = naive(re, im, inverse);
        for (let i = 0; i < n; i++) {
          expect(Math.abs((a[i] as number) - (er[i] as number))).toBeLessThan(1e-9);
          expect(Math.abs((b[i] as number) - (ei[i] as number))).toBeLessThan(1e-9);
        }
      }
    },
  );

  it('round-trips a long awkward length (Bluestein) and a smooth one', () => {
    for (const n of [4999, 6120, 7000]) {
      const [re, im] = signal(n);
      const a = Float64Array.from(re);
      const b = Float64Array.from(im);
      const plan = new Fft(n);
      plan.forward(a, b);
      plan.inverse(a, b);
      for (let i = 0; i < n; i += 97)
        expect(Math.abs((a[i] as number) - (re[i] as number))).toBeLessThan(1e-8);
    }
  });

  it('rejects a bad length and caches plans', () => {
    expect(() => new Fft(0)).toThrow(RangeError);
    expect(planFor(64)).toBe(planFor(64));
    for (let n = 100; n < 112; n++) planFor(n);
    expect(planFor(100).n).toBe(100);
  });
});

describe('2-D transform', () => {
  it.each([
    [4, 6],
    [7, 5],
    [20, 33],
    [17, 17],
  ])('%i x %i equals separable DFTs and inverts', (h, w) => {
    const re = new Float32Array(h * w);
    const im = new Float32Array(h * w);
    for (let i = 0; i < h * w; i++) re[i] = ((i * 37) % 101) / 10;
    const orig = Float32Array.from(re);
    // reference: rows then columns with the naive DFT
    const rr: number[][] = [];
    const ri: number[][] = [];
    for (let y = 0; y < h; y++) {
      const [a, b] = naive(
        Array.from(orig.subarray(y * w, y * w + w)),
        new Array<number>(w).fill(0),
        false,
      );
      rr.push(a);
      ri.push(b);
    }
    const refRe = new Float64Array(h * w);
    const refIm = new Float64Array(h * w);
    for (let x = 0; x < w; x++) {
      const [a, b] = naive(
        rr.map((r) => r[x] as number),
        ri.map((r) => r[x] as number),
        false,
      );
      for (let y = 0; y < h; y++) {
        refRe[y * w + x] = a[y] as number;
        refIm[y * w + x] = b[y] as number;
      }
    }
    fft2Planes(re, im, h, w, false);
    for (let i = 0; i < h * w; i++) {
      expect(Math.abs((re[i] as number) - (refRe[i] as number))).toBeLessThan(2e-4);
      expect(Math.abs((im[i] as number) - (refIm[i] as number))).toBeLessThan(2e-4);
    }
    fft2Planes(re, im, h, w, true);
    for (let i = 0; i < h * w; i++)
      expect(Math.abs((re[i] as number) - (orig[i] as number))).toBeLessThan(2e-5);
  });

  it('shifts the zero frequency as fftshift does', () => {
    expect(Array.from({ length: 6 }, (_, i) => unshiftedIndex(i, 6))).toEqual([3, 4, 5, 0, 1, 2]);
    expect(Array.from({ length: 5 }, (_, i) => unshiftedIndex(i, 5))).toEqual([3, 4, 0, 1, 2]);
  });

  it.each([
    [6, 8],
    [7, 9],
    [5, 12],
  ])('%i x %i: the real-pair paths equal the plain ones', (h, w) => {
    const re = new Float32Array(h * w).map((_, i) => ((i * 53) % 97) / 7);
    const a = { re: Float32Array.from(re), im: new Float32Array(h * w) };
    const b = { re: Float32Array.from(re), im: new Float32Array(h * w) };
    fft2Planes(a.re, a.im, h, w, false);
    fft2Planes(b.re, b.im, h, w, false, { realInput: true });
    for (let i = 0; i < h * w; i++) {
      expect(Math.abs((a.re[i] as number) - (b.re[i] as number))).toBeLessThan(1e-3);
      expect(Math.abs((a.im[i] as number) - (b.im[i] as number))).toBeLessThan(1e-3);
    }
    // a spectrum that is not Hermitian: only the real part of the inverse is asked for
    const sr = new Float32Array(h * w).map((_, i) => Math.sin(i * 0.9));
    const si = new Float32Array(h * w).map((_, i) => Math.cos(i * 1.7));
    const c = { re: Float32Array.from(sr), im: Float32Array.from(si) };
    const d = { re: Float32Array.from(sr), im: Float32Array.from(si) };
    fft2Planes(c.re, c.im, h, w, true);
    fft2Planes(d.re, d.im, h, w, true, { realOutput: true });
    for (let i = 0; i < h * w; i++) {
      expect(Math.abs((c.re[i] as number) - (d.re[i] as number))).toBeLessThan(1e-4);
      expect(d.im[i]).toBe(0);
    }
  });
});
