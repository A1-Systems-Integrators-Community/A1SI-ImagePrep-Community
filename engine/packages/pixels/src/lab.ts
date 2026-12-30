// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (C) 2000-2008, Intel Corporation, all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2009, Willow Garage Inc., all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2014-2015, Itseez Inc., all rights reserved.
// SPDX-FileCopyrightText: The holders OpenCV's COPYRIGHT file names (engine/notices/texts/opencv/2-COPYRIGHT)
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Ported from OpenCV 5.1.0: modules/imgproc/src/color_lab.cpp, color_hsv.simd.hpp and smooth.dispatch.cpp (the
// Gaussian).
// OpenCV's color_lab.cpp says of itself:
//   The function for RGB to Lab conversion is based on the MATLAB script
//   RGB2Lab.m translated by Mark Ruzon from C code by Yossi Rubner, 23 September 1997.
//   See the page [http://vision.stanford.edu/~ruzon/software/rgblab.html]
// The notices are in engine/notices/texts/opencv.
//
// OpenCV's 8-bit color conversions (RGB to LAB, RGB to HSV) and its Gaussian blur, written for typed arrays. The
// float formulas are OpenCV's (D65, sRGB primaries, a and b offset by 128, L scaled to 0..255). `cv` uses
// them too: this is the one copy. Against OpenCV 5.1 over all 2^24 inputs, RGB
// to LAB differs on 1,135 colors and LAB to RGB on 0.3% of channel values, by at most 3 levels (class P/V).
import { clamp8 } from './raster.js';
import { roundHalfEven } from './util.js';

const XN = 0.950456;
const ZN = 1.088754;
const EPS = 0.008856;

// OpenCV's 8-bit path is fixed point: a gamma table scaled by 2^3, a cube-root table, and integer coefficients, built
// in float32 as OpenCV builds them (Math.fround). CLAHE multiplies a one-level difference in L by the slope of its
// look-up table, so the forward direction follows OpenCV's integer steps.
const LAB_SHIFT = 12;
const GAMMA_SHIFT = 3;
const LAB_SHIFT2 = LAB_SHIFT + GAMMA_SHIFT;
const f32 = Math.fround;

function applyGamma(x: number): number {
  return x <= 0.04045 ? f32(x * f32(1 / 12.92)) : f32(Math.pow((x + 0.055) * (1 / 1.055), 2.4));
}

const GAMMA_TAB = Uint16Array.from({ length: 256 }, (_, i) =>
  Math.min(
    65535,
    Math.max(0, roundHalfEven(f32(255 * (1 << GAMMA_SHIFT)) * applyGamma(f32(i * f32(1 / 255))))),
  ),
);
// COLOR_LBGR2Lab (linear light, no curve): OpenCV's `linearGammaTab_b`, i x 2^3
const LINEAR_TAB = Uint16Array.from({ length: 256 }, (_, i) => i * (1 << GAMMA_SHIFT));

const CBRT_TAB = Uint16Array.from({ length: (256 * 3 * (1 << GAMMA_SHIFT)) / 2 }, (_, i) => {
  const f = f32(i / f32(255 * (1 << GAMMA_SHIFT)));
  const v = (1 << LAB_SHIFT2) * (f < EPS ? f32(f * 7.787) + 0.13793103448275862 : Math.cbrt(f));
  return Math.min(65535, Math.max(0, roundHalfEven(v)));
});

// sRGB to XYZ (D65) over the white point, RGB order, in LAB_SHIFT fixed point
const WHITE = [XN, 1, ZN];
const MATRIX = [
  0.412453, 0.35758, 0.180423, 0.212671, 0.71516, 0.072169, 0.019334, 0.119193, 0.950227,
];
const COEF = MATRIX.map((m, i) =>
  roundHalfEven(f32(f32(m) * f32(1 / WHITE[Math.floor(i / 3)]!)) * (1 << LAB_SHIFT)),
);
const L_SCALE = Math.floor((116 * 255 + 50) / 100);
const L_SHIFT = -Math.floor((16 * 255 * (1 << LAB_SHIFT2) + 50) / 100);
const descale = (x: number, n: number): number => (x + (1 << (n - 1))) >> n;

/**
 * One RGB pixel to 8-bit L, a, b (OpenCV's COLOR_RGB2LAB on uint8), written to `out[at..at+2]`. With `linear` the
 * samples are linear light (COLOR_LRGB2LAB), as `fastNlMeansDenoisingColored` converts.
 */
export function rgbToLab8(
  r: number,
  g: number,
  b: number,
  out: Uint8Array | number[],
  at = 0,
  linear = false,
): void {
  const tab = linear ? LINEAR_TAB : GAMMA_TAB;
  const R = tab[r]!;
  const G = tab[g]!;
  const B = tab[b]!;
  const fX = CBRT_TAB[descale(R * COEF[0]! + G * COEF[1]! + B * COEF[2]!, LAB_SHIFT)]!;
  const fY = CBRT_TAB[descale(R * COEF[3]! + G * COEF[4]! + B * COEF[5]!, LAB_SHIFT)]!;
  const fZ = CBRT_TAB[descale(R * COEF[6]! + G * COEF[7]! + B * COEF[8]!, LAB_SHIFT)]!;
  out[at] = clamp8(descale(L_SCALE * fY + L_SHIFT, LAB_SHIFT2));
  out[at + 1] = clamp8(descale(500 * (fX - fY) + 128 * (1 << LAB_SHIFT2), LAB_SHIFT2));
  out[at + 2] = clamp8(descale(200 * (fY - fZ) + 128 * (1 << LAB_SHIFT2), LAB_SHIFT2));
}

// The sRGB curve as a table with linear interpolation (what OpenCV does too): a Math.pow per channel per pixel cost
// 150 M calls at 50 MP. 4,096 steps keep the error under a hundredth of a level except in the toe, where the curve is
// linear.
const ENCODE_STEPS = 4096;
const ENCODE_TAB = Float64Array.from({ length: ENCODE_STEPS + 2 }, (_, i) => {
  const v = Math.min(1, i / ENCODE_STEPS);
  return (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055) * 255;
});

function encodeSrgb(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 255;
  const p = v * ENCODE_STEPS;
  const i = Math.floor(p);
  const a = ENCODE_TAB[i]!;
  return clamp8(roundHalfEven(a + (ENCODE_TAB[i + 1]! - a) * (p - i)));
}

const encodeLinear = (v: number): number => clamp8(roundHalfEven(v * 255));

/** One 8-bit L, a, b to RGB (COLOR_LAB2RGB on uint8), written to `out[at..at+2]`; `linear`: COLOR_LAB2LRGB. */
export function lab8ToRgb(
  l8: number,
  a8: number,
  b8: number,
  out: Uint8Array,
  at = 0,
  linear = false,
): void {
  const encode = linear ? encodeLinear : encodeSrgb;
  const L = (l8 * 100) / 255;
  const a = a8 - 128;
  const b = b8 - 128;
  const fy = (L + 16) / 116;
  const y = L > 7.9996 ? fy * fy * fy : L / 903.3;
  const fyy = L > 7.9996 ? fy : 7.787 * y + 16 / 116;
  const fx = a / 500 + fyy;
  const fz = fyy - b / 200;
  const x = (fx * fx * fx > EPS ? fx * fx * fx : (fx - 16 / 116) / 7.787) * XN;
  const z = (fz * fz * fz > EPS ? fz * fz * fz : (fz - 16 / 116) / 7.787) * ZN;
  out[at] = encode(3.240479 * x - 1.53715 * y - 0.498535 * z);
  out[at + 1] = encode(-0.969256 * x + 1.875992 * y + 0.041556 * z);
  out[at + 2] = encode(0.055648 * x - 0.204043 * y + 1.057311 * z);
}

// ---- HSV (H 0..179, S and V 0..255) --------------------------------------------------------------------------

const HSHIFT = 12;
const SDIV = new Int32Array(256);
const HDIV = new Int32Array(256);
for (let i = 1; i < 256; i++) {
  SDIV[i] = Math.round((255 << HSHIFT) / i);
  HDIV[i] = Math.round((180 << HSHIFT) / (6 * i));
}

/** OpenCV's COLOR_RGB2HSV on uint8 (integer arithmetic, exact). */
export function rgbToHsv8(
  r: number,
  g: number,
  b: number,
  out: Uint8Array | number[],
  at = 0,
): void {
  const v = Math.max(r, g, b);
  const vmin = Math.min(r, g, b);
  const diff = v - vmin;
  const vr = v === r ? -1 : 0;
  const vg = v === g ? -1 : 0;
  const s = (diff * SDIV[v]! + (1 << (HSHIFT - 1))) >> HSHIFT;
  let h = (vr & (g - b)) + (~vr & ((vg & (b - r + 2 * diff)) + (~vg & (r - g + 4 * diff))));
  h = (h * HDIV[diff]! + (1 << (HSHIFT - 1))) >> HSHIFT;
  h += h < 0 ? 180 : 0;
  out[at] = h;
  out[at + 1] = s;
  out[at + 2] = v;
}

const F = Math.fround;

/** COLOR_HSV2RGB on uint8: OpenCV's float32 path (the sector table and the same rounding steps). */
export function hsv8ToRgb(h8: number, s8: number, v8: number, out: Uint8Array, at = 0): void {
  const s = F(s8 * F(1 / 255));
  const v = F(v8 * F(1 / 255));
  let h = F(h8 * F(6 / 180));
  const sector = Math.min(5, Math.max(0, Math.floor(h)));
  h = F(h - sector);
  const t1 = F(v * F(1 - s));
  const t2 = F(v * F(1 - F(s * h)));
  const t3 = F(v * F(1 - F(s * F(1 - h))));
  const table: Array<[number, number, number]> = [
    [v, t3, t1],
    [t2, v, t1],
    [t1, v, t3],
    [t1, t2, v],
    [t3, t1, v],
    [v, t1, t2],
  ];
  const c = table[sector]!;
  out[at] = Math.floor(F(c[0] * 255));
  out[at + 1] = Math.floor(F(c[1] * 255));
  out[at + 2] = Math.floor(F(c[2] * 255));
}

// ---- Gaussian blur (OpenCV's GaussianBlur, ksize (0, 0), float32, BORDER_REFLECT_101) ------------------------------

/** The kernel OpenCV builds for a float image: size `round(sigma * 8 + 1) | 1`, normalized, float32. */
export function gaussianKernel(sigma: number): Float32Array {
  const size = Math.round(sigma * 4 * 2 + 1) | 1;
  const k = new Float64Array(size);
  const c = (size - 1) / 2;
  let sum = 0;
  for (let i = 0; i < size; i++) {
    k[i] = Math.exp(-((i - c) ** 2) / (2 * sigma * sigma));
    sum += k[i]!;
  }
  const out = new Float32Array(size);
  for (let i = 0; i < size; i++) out[i] = k[i]! / sum;
  return out;
}

/** BORDER_REFLECT_101 for index `i` in `[0, n)`. */
export function reflect101(i: number, n: number): number {
  if (n === 1) return 0;
  const period = 2 * (n - 1);
  let m = ((i % period) + period) % period;
  if (m >= n) m = period - m;
  return m;
}

/** A separable convolution with OpenCV's kernel: rows into a plane, then rows of rows (contiguous passes). */
function blurDirect(src: Float32Array, width: number, height: number, sigma: number): Float32Array {
  const kernel = gaussianKernel(sigma);
  const r = (kernel.length - 1) / 2;
  const tmp = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const base = y * width;
    for (let x = 0; x < width; x++) {
      let s = 0;
      if (x >= r && x < width - r) {
        for (let k = -r; k <= r; k++) s += src[base + x + k]! * kernel[k + r]!;
      } else {
        for (let k = -r; k <= r; k++) s += src[base + reflect101(x + k, width)]! * kernel[k + r]!;
      }
      tmp[base + x] = s;
    }
  }
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const o = y * width;
    for (let k = -r; k <= r; k++) {
      const from = reflect101(y + k, height) * width;
      const w = kernel[k + r]!;
      for (let x = 0; x < width; x++) out[o + x] = out[o + x]! + tmp[from + x]! * w;
    }
  }
  return out;
}

/** Sigmas above this are blurred on a reduced plane (the kernel would be hundreds of taps wide). */
const DIRECT_SIGMA = 6;

/**
 * A Gaussian blur of a float plane. Up to sigma 6 it is OpenCV's kernel exactly; for a larger sigma (clarity) the
 * plane is box-reduced by an integer factor, blurred there and enlarged bilinearly, with the reduction's own blur
 * taken out of sigma: the result is a smooth low-pass within about a level of the full kernel's.
 */
export function blurPlane(
  plane: Float32Array,
  width: number,
  height: number,
  sigma: number,
): Float32Array {
  if (sigma <= DIRECT_SIGMA) return blurDirect(plane, width, height, sigma);
  const f = Math.max(2, Math.floor(sigma / 3));
  const sw = Math.ceil(width / f);
  const sh = Math.ceil(height / f);
  const small = new Float32Array(sw * sh);
  for (let sy = 0; sy < sh; sy++) {
    for (let sx = 0; sx < sw; sx++) {
      let sum = 0;
      let n = 0;
      for (let y = sy * f; y < Math.min(height, sy * f + f); y++) {
        for (let x = sx * f; x < Math.min(width, sx * f + f); x++) {
          sum += plane[y * width + x]!;
          n++;
        }
      }
      small[sy * sw + sx] = sum / n;
    }
  }
  const smoothed = blurDirect(
    small,
    sw,
    sh,
    Math.sqrt(Math.max(0.25, sigma * sigma - (f * f) / 6)) / f,
  );
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const fy = Math.min(sh - 1, Math.max(0, (y + 0.5) / f - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(sh - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < width; x++) {
      const fx = Math.min(sw - 1, Math.max(0, (x + 0.5) / f - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(sw - 1, x0 + 1);
      const tx = fx - x0;
      const top = smoothed[y0 * sw + x0]! * (1 - tx) + smoothed[y0 * sw + x1]! * tx;
      const bottom = smoothed[y1 * sw + x0]! * (1 - tx) + smoothed[y1 * sw + x1]! * tx;
      out[y * width + x] = top * (1 - ty) + bottom * ty;
    }
  }
  return out;
}
