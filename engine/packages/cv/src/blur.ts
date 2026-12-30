// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (C) 2000-2008, Intel Corporation, all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2009, Willow Garage Inc., all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2014-2015, Itseez Inc., all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2000-2008, 2018, Intel Corporation, all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2025, Advanced Micro Devices, all rights reserved.
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Ported from OpenCV 5.1.0: modules/imgproc/src/smooth.dispatch.cpp (the Gaussian kernels) and
// bilateral_filter.dispatch.cpp. The notices are in engine/notices/texts/opencv.
//
// Smoothing filters as OpenCV runs them on 8-bit and float planes:
// - `gaussianBlur8`: OpenCV's `GaussianBlur` of uint8 data, the bit-exact fixed-point path (a kernel of 8 fraction
//   bits made by error diffusion, a uint16 row pass, a 16-bit vertical pass rounded once), reflect-101 border.
// - `gaussianMean8`: the float path with an explicit kernel size (`adaptiveThreshold`), any border.
// - `bilateral8`: OpenCV's `bilateralFilter` of 8-bit RGB (the L1 color distance through a 256*cn table).
// - `bilateralFloat`: OpenCV's `bilateralFilter` of a float32 plane (the exp table with linear interpolation).
import { gaussianKsize, reflect101 } from '@imageprep/scoring';

/** OpenCV's `getGaussianKernelBitExact` in float64 (sigma <= 0 takes the size's default sigma). */
export function gaussianKernelExact(n: number, sigma: number): Float64Array {
  const s = sigma > 0 ? sigma : n * 0.15 + 0.35;
  const scale2X = -0.125 / (s * s);
  const n2 = (n - 1) >> 1;
  const values = new Float64Array(n2);
  let sum = 0;
  for (let i = 0, x = 1 - n; i < n2; i++, x += 2) {
    const t = Math.exp(x * x * scale2X);
    values[i] = t;
    sum += t;
  }
  sum = sum * 2 + 1;
  const mul = 1 / sum;
  const out = new Float64Array(n);
  for (let i = 0; i < n2; i++) {
    out[i] = values[i]! * mul;
    out[n - 1 - i] = out[i]!;
  }
  out[n2] = mul;
  return out;
}

/** `getGaussianKernelFixedPoint_ED`: the kernel in `bits` fraction bits, rounded with error diffusion, summing to one. */
export function gaussianKernelFixed(n: number, sigma: number, bits = 8): Int32Array {
  const k = gaussianKernelExact(n, sigma);
  const one = 2 ** bits;
  const out = new Int32Array(n);
  const n2 = n >> 1;
  let err = 0;
  let sum = 0;
  for (let i = 0; i < n2; i++) {
    const adj = k[i]! * one + err;
    const v = roundHalfEven(adj);
    err = adj - v;
    out[i] = v;
    out[n - 1 - i] = v;
    sum += v;
  }
  out[n2] = one - 2 * sum;
  return out;
}

function roundHalfEven(v: number): number {
  const f = Math.floor(v);
  const d = v - f;
  return d > 0.5 || (d === 0.5 && (f & 1) === 1) ? f + 1 : f;
}

/**
 * OpenCV's `GaussianBlur(plane, (0, 0), sigma)` of one uint8 plane (ksize from sigma: 3 sigma a side), bit-exact with
 * OpenCV's fixed-point path: the row pass keeps 8 fraction bits in 16 bits, the column pass rounds `(v + 2^15) >> 16`.
 */
export function gaussianBlur8(
  src: Uint8Array,
  width: number,
  height: number,
  sigma: number,
  ksize = 0,
): Uint8Array {
  const n = ksize > 0 ? ksize : gaussianKsize(sigma, true);
  const k = gaussianKernelFixed(n, sigma);
  const r = n >> 1;
  const rows = new Uint16Array(width * height);
  const xi = new Int32Array(width + 2 * r);
  for (let i = 0; i < xi.length; i++) xi[i] = reflect101(i - r, width);
  for (let y = 0; y < height; y++) {
    const o = y * width;
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let t = 0; t < n; t++) acc += k[t]! * src[o + xi[x + t]!]!;
      rows[o + x] = acc;
    }
  }
  const out = new Uint8Array(width * height);
  const acc = new Float64Array(width);
  for (let y = 0; y < height; y++) {
    acc.fill(0);
    for (let t = 0; t < n; t++) {
      const ro = reflect101(y - r + t, height) * width;
      const kt = k[t]!;
      for (let x = 0; x < width; x++) acc[x] = acc[x]! + kt * rows[ro + x]!;
    }
    const o = y * width;
    for (let x = 0; x < width; x++) {
      const v = Math.floor((acc[x]! + 32768) / 65536);
      out[o + x] = v > 255 ? 255 : v;
    }
  }
  return out;
}

/** OpenCV's fixed small kernels, used for an odd size up to 7 when sigma <= 0 (`getGaussianKernel`). */
const SMALL_GAUSSIAN: Readonly<Record<number, number[]>> = {
  1: [1],
  3: [0.25, 0.5, 0.25],
  5: [0.0625, 0.25, 0.375, 0.25, 0.0625],
  7: [0.03125, 0.109375, 0.21875, 0.28125, 0.21875, 0.109375, 0.03125],
};

/** OpenCV's `getGaussianKernel(n, sigma)` (float64 values of its float kernel). */
export function gaussianKernelFloat(n: number, sigma: number): Float64Array {
  const fixed = sigma <= 0 ? SMALL_GAUSSIAN[n] : undefined;
  if (fixed) return Float64Array.from(fixed);
  const s = sigma > 0 ? sigma : ((n - 1) * 0.5 - 1) * 0.3 + 0.8;
  const scale = -0.5 / (s * s);
  const k = new Float64Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const x = i - (n - 1) * 0.5;
    k[i] = Math.fround(Math.exp(scale * x * x));
    sum += k[i]!;
  }
  for (let i = 0; i < n; i++) k[i] = Math.fround(k[i]! / sum);
  return k;
}

export type BorderIndex = (i: number, n: number) => number;
export const replicate: BorderIndex = (i, n) => (i < 0 ? 0 : i >= n ? n - 1 : i);

/**
 * The float Gaussian of a uint8 plane with an explicit `n` x `n` kernel (sigma 0: the size's default), rounded to uint8:
 * `adaptiveThreshold`'s mean (`convertTo(CV_32F)`, `GaussianBlur`, `convertTo(CV_8U)`).
 */
export function gaussianMean8(
  src: Uint8Array,
  width: number,
  height: number,
  n: number,
  border: BorderIndex,
  _signal?: AbortSignal,
): Uint8Array {
  const k = gaussianKernelFloat(n, 0);
  const r = n >> 1;
  const rows = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const o = y * width;
    for (let x = 0; x < width; x++) {
      let acc = 0;
      for (let t = 0; t < n; t++) acc += k[t]! * src[o + border(x - r + t, width)]!;
      rows[o + x] = acc;
    }
  }
  const out = new Uint8Array(width * height);
  const acc = new Float64Array(width);
  for (let y = 0; y < height; y++) {
    acc.fill(0);
    for (let t = 0; t < n; t++) {
      const ro = border(y - r + t, height) * width;
      const kt = k[t]!;
      for (let x = 0; x < width; x++) acc[x] = acc[x]! + kt * rows[ro + x]!;
    }
    const o = y * width;
    for (let x = 0; x < width; x++) out[o + x] = sat(Math.fround(acc[x]!));
  }
  return out;
}

function sat(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : roundHalfEven(v);
}

interface SpaceTaps {
  dy: Int32Array;
  dx: Int32Array;
  weight: Float32Array;
}

/** The disc of offsets within `radius` and their spatial weights, in OpenCV's order (rows, then columns). */
function spaceTaps(radius: number, sigmaSpace: number): SpaceTaps {
  const coeff = -0.5 / (sigmaSpace * sigmaSpace);
  const dy: number[] = [];
  const dx: number[] = [];
  const w: number[] = [];
  for (let i = -radius; i <= radius; i++) {
    for (let j = -radius; j <= radius; j++) {
      const rr = Math.sqrt(i * i + j * j);
      if (rr > radius) continue;
      dy.push(i);
      dx.push(j);
      w.push(Math.fround(Math.exp(rr * rr * coeff)));
    }
  }
  return { dy: Int32Array.from(dy), dx: Int32Array.from(dx), weight: Float32Array.from(w) };
}

const bilateralRadius = (d: number, sigmaSpace: number) =>
  Math.max(d <= 0 ? roundHalfEven(sigmaSpace * 1.5) : d >> 1, 1);

/**
 * OpenCV's `bilateralFilter(rgb, d, sigmaColor, sigmaSpace)` of interleaved 8-bit RGB (3 channels), reflect-101 border.
 * The color weight is indexed by the L1 distance |dr| + |dg| + |db|, as OpenCV's.
 */
export function bilateral8(
  src: Uint8Array,
  width: number,
  height: number,
  d: number,
  sigmaColor: number,
  sigmaSpace: number,
  _signal?: AbortSignal,
): Uint8Array {
  const sc = sigmaColor <= 0 ? 1 : sigmaColor;
  const ss = sigmaSpace <= 0 ? 1 : sigmaSpace;
  const radius = bilateralRadius(d, ss);
  const colorCoeff = -0.5 / (sc * sc);
  const color = new Float32Array(256 * 3);
  for (let i = 0; i < color.length; i++) color[i] = Math.fround(Math.exp(i * i * colorCoeff));
  const taps = spaceTaps(radius, ss);
  const nTaps = taps.weight.length;
  const out = new Uint8Array(src.length);
  const xi = new Int32Array(width + 2 * radius);
  for (let i = 0; i < xi.length; i++) xi[i] = reflect101(i - radius, width) * 3;
  const rowOff = new Int32Array(nTaps);
  for (let y = 0; y < height; y++) {
    for (let k = 0; k < nTaps; k++) rowOff[k] = reflect101(y + taps.dy[k]!, height) * width * 3;
    const o = y * width * 3;
    for (let x = 0; x < width; x++) {
      const c = o + x * 3;
      const r0 = src[c]!;
      const g0 = src[c + 1]!;
      const b0 = src[c + 2]!;
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let ws = 0;
      for (let k = 0; k < nTaps; k++) {
        const p = rowOff[k]! + xi[x + radius + taps.dx[k]!]!;
        const r = src[p]!;
        const g = src[p + 1]!;
        const b = src[p + 2]!;
        const dist =
          (r > r0 ? r - r0 : r0 - r) + (g > g0 ? g - g0 : g0 - g) + (b > b0 ? b - b0 : b0 - b);
        const w = taps.weight[k]! * color[dist]!;
        sr += r * w;
        sg += g * w;
        sb += b * w;
        ws += w;
      }
      const inv = 1 / ws;
      out[c] = sat(sr * inv);
      out[c + 1] = sat(sg * inv);
      out[c + 2] = sat(sb * inv);
    }
  }
  return out;
}

/** OpenCV's `bilateralFilter` of one float32 plane (`dehaze`'s transmission map), into a new plane. */
export function bilateralFloat(
  src: Float32Array,
  width: number,
  height: number,
  d: number,
  sigmaColor: number,
  sigmaSpace: number,
): Float32Array {
  const sc = sigmaColor <= 0 ? 1 : sigmaColor;
  const ss = sigmaSpace <= 0 ? 1 : sigmaSpace;
  const radius = bilateralRadius(d, ss);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < src.length; i++) {
    const v = src[i]!;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (Math.abs(lo - hi) < 1.1920929e-7) return Float32Array.from(src);
  const colorCoeff = -0.5 / (sc * sc);
  const bins = 1 << 12;
  const len = Math.fround(hi - lo);
  const scaleIndex = Math.fround(bins / len);
  const lut = new Float32Array(bins + 2);
  let last = 1;
  for (let i = 0; i < bins + 2; i++) {
    if (last > 0) {
      const val = i / scaleIndex;
      lut[i] = Math.fround(Math.exp(val * val * colorCoeff));
      last = lut[i]!;
    } else lut[i] = 0;
  }
  const taps = spaceTaps(radius, ss);
  const nTaps = taps.weight.length;
  const out = new Float32Array(src.length);
  const rowOff = new Int32Array(nTaps);
  const xi = new Int32Array(width + 2 * radius);
  for (let i = 0; i < xi.length; i++) xi[i] = reflect101(i - radius, width);
  for (let y = 0; y < height; y++) {
    for (let k = 0; k < nTaps; k++) rowOff[k] = reflect101(y + taps.dy[k]!, height) * width;
    const o = y * width;
    for (let x = 0; x < width; x++) {
      const v0 = src[o + x]!;
      let sum = 0;
      let ws = 0;
      for (let k = 0; k < nTaps; k++) {
        const v = src[rowOff[k]! + xi[x + radius + taps.dx[k]!]!]!;
        let alpha = Math.fround(Math.abs(v - v0) * scaleIndex);
        const idx = Math.floor(alpha);
        alpha -= idx;
        const w = taps.weight[k]! * (lut[idx]! + alpha * (lut[idx + 1]! - lut[idx]!));
        sum += v * w;
        ws += w;
      }
      out[o + x] = sum / ws;
    }
  }
  return out;
}
