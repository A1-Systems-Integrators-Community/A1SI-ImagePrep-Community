// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause AND MIT
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright: 2009-2022 the scikit-image team
// SPDX-FileCopyrightText: Copyright (c) 2006-2012 Filip Wasilewski <http://en.ig.ma/>
// SPDX-FileCopyrightText: Copyright (c) 2012-2016 The PyWavelets Developers
// SPDX-FileCopyrightText: Copyright (c) 2012-2018 The PyWavelets Developers
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Follows scikit-image 0.26.0 (src/skimage/restoration/_denoise.py) and PyWavelets (pywt/_multidim.py,
// _multilevel.py). The notices are in engine/notices/texts/scikit-image and engine/notices/texts/pywavelets.
//
// The two scikit-image denoisers the denoise step uses, one float32 channel plane at a time (values 0 to 1):
// - `denoiseWaveletPlane`: `denoise_wavelet(..., wavelet="db1", method="BayesShrink", mode="soft")` with a given
//   sigma: PyWavelets' Haar `wavedecn` (symmetric extension) to max(levels - 3, 1) levels, a BayesShrink threshold per
//   detail band, soft thresholding, `waverecn`, cropped to the input.
// - `denoiseTvPlane`: `_denoise_tv_chambolle_nd` (Chambolle's projection, eps 2e-4, at most 200 iterations).
// scikit-image works in float64; these keep float32 planes (the memory rule) and float64 sums.

const C = 0.7071067811865476; // the Haar filter tap

interface Bands {
  h: number;
  w: number;
  ad: Float32Array;
  da: Float32Array;
  dd: Float32Array;
}

/** One 2-D Haar level: approximation (returned) and the three detail bands, each ceil(h/2) x ceil(w/2). */
function dwt2(src: Float32Array, h: number, w: number): { a: Float32Array; bands: Bands } {
  const h2 = (h + 1) >> 1;
  const w2 = (w + 1) >> 1;
  const a = new Float32Array(h2 * w2);
  const ad = new Float32Array(h2 * w2);
  const da = new Float32Array(h2 * w2);
  const dd = new Float32Array(h2 * w2);
  for (let i = 0; i < h2; i++) {
    const r0 = 2 * i * w;
    const r1 = Math.min(2 * i + 1, h - 1) * w; // symmetric extension repeats the last row
    for (let j = 0; j < w2; j++) {
      const c0 = 2 * j;
      const c1 = Math.min(2 * j + 1, w - 1);
      const x00 = src[r0 + c0]!;
      const x01 = src[r0 + c1]!;
      const x10 = src[r1 + c0]!;
      const x11 = src[r1 + c1]!;
      // axis 0 (rows) first, then axis 1, as `dwtn` does: 'a'/'d' along rows, then along columns
      const ra0 = C * x00 + C * x10; // row-approx at column c0
      const ra1 = C * x01 + C * x11;
      const rd0 = C * x00 - C * x10; // row-detail
      const rd1 = C * x01 - C * x11;
      const o = i * w2 + j;
      a[o] = C * ra0 + C * ra1;
      ad[o] = C * ra0 - C * ra1;
      da[o] = C * rd0 + C * rd1;
      dd[o] = C * rd0 - C * rd1;
    }
  }
  return { a, bands: { h: h2, w: w2, ad, da, dd } };
}

/** The inverse of one level, cropped to `h` x `w`. */
function idwt2(a: Float32Array, b: Bands, h: number, w: number): Float32Array {
  const out = new Float32Array(h * w);
  for (let i = 0; i < b.h; i++) {
    for (let j = 0; j < b.w; j++) {
      const o = i * b.w + j;
      const A = a[o]!;
      const AD = b.ad[o]!;
      const DA = b.da[o]!;
      const DD = b.dd[o]!;
      // undo axis 1, then axis 0
      const ra0 = C * A + C * AD;
      const ra1 = C * A - C * AD;
      const rd0 = C * DA + C * DD;
      const rd1 = C * DA - C * DD;
      const y0 = 2 * i;
      const y1 = 2 * i + 1;
      const x0 = 2 * j;
      const x1 = 2 * j + 1;
      if (y0 < h) {
        if (x0 < w) out[y0 * w + x0] = C * ra0 + C * rd0;
        if (x1 < w) out[y0 * w + x1] = C * ra1 + C * rd1;
      }
      if (y1 < h) {
        if (x0 < w) out[y1 * w + x0] = C * ra0 - C * rd0;
        if (x1 < w) out[y1 * w + x1] = C * ra1 - C * rd1;
      }
    }
  }
  return out;
}

const EPS64 = 2.220446049250313e-16;

function bayesSoft(band: Float32Array, variance: number): void {
  let s = 0;
  for (let i = 0; i < band.length; i++) s += band[i]! * band[i]!;
  const dvar = s / band.length;
  const t = variance / Math.sqrt(Math.max(dvar - variance, EPS64));
  for (let i = 0; i < band.length; i++) {
    const v = band[i]!;
    const m = Math.abs(v);
    band[i] = m > t ? (v > 0 ? m - t : t - m) : 0;
  }
}

/** PyWavelets' `dwtn_max_level` for the Haar wavelet: floor(log2(shortest side)). */
export const haarMaxLevel = (h: number, w: number): number => Math.floor(Math.log2(Math.min(h, w)));

/** `denoise_wavelet` of one channel (sigma given, BayesShrink, soft, Haar), in place. */
export function denoiseWaveletPlane(
  plane: Float32Array,
  h: number,
  w: number,
  sigma: number,
): void {
  const levels = Math.max(haarMaxLevel(h, w) - 3, 1);
  const variance = sigma * sigma;
  const shapes: Array<[number, number]> = [];
  const bands: Bands[] = [];
  let a = plane;
  let ch = h;
  let cw = w;
  for (let l = 0; l < levels; l++) {
    shapes.push([ch, cw]);
    const r = dwt2(a, ch, cw);
    bands.push(r.bands);
    a = r.a;
    ch = r.bands.h;
    cw = r.bands.w;
  }
  for (const b of bands) {
    bayesSoft(b.ad, variance);
    bayesSoft(b.da, variance);
    bayesSoft(b.dd, variance);
  }
  for (let l = levels - 1; l >= 0; l--) {
    const [sh, sw] = shapes[l]!;
    a = idwt2(a, bands[l]!, sh, sw);
  }
  plane.set(a);
}

/** `_denoise_tv_chambolle_nd` of one 2-D channel, returning the denoised plane. */
export function denoiseTvPlane(
  image: Float32Array,
  h: number,
  w: number,
  weight: number,
  eps = 2e-4,
  maxIter = 200,
  _signal?: AbortSignal,
): Float32Array {
  const n = h * w;
  const p0 = new Float32Array(n); // along axis 0 (rows)
  const p1 = new Float32Array(n); // along axis 1 (columns)
  const out = new Float32Array(n);
  const tau = 1 / 4;
  let eInit = 0;
  let ePrev = 0;
  for (let it = 0; it < maxIter; it++) {
    let e = 0;
    if (it > 0) {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          let d = -(p0[i]! + p1[i]!);
          if (y > 0) d += p0[i - w]!;
          if (x > 0) d += p1[i - 1]!;
          out[i] = image[i]! + d;
          e += d * d;
        }
      }
    } else out.set(image);
    let normSum = 0;
    const k = tau / weight;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const g0 = y + 1 < h ? out[i + w]! - out[i]! : 0;
        const g1 = x + 1 < w ? out[i + 1]! - out[i]! : 0;
        const norm = Math.sqrt(g0 * g0 + g1 * g1);
        normSum += norm;
        const div = norm * k + 1;
        p0[i] = (p0[i]! - tau * g0) / div;
        p1[i] = (p1[i]! - tau * g1) / div;
      }
    }
    e = (e + weight * normSum) / n;
    if (it === 0) {
      eInit = e;
      ePrev = e;
    } else {
      if (Math.abs(ePrev - e) < eps * eInit) break;
      ePrev = e;
    }
  }
  return out;
}
