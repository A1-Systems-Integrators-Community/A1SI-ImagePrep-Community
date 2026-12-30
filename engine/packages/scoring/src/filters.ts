// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (C) 2000, Intel Corporation, all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2014, Itseez Inc., all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2000-2008, Intel Corporation, all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2009, Willow Garage Inc., all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2014-2015, Itseez Inc., all rights reserved.
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Ported from OpenCV 5.1.0: modules/imgproc/src/canny.cpp and smooth.dispatch.cpp (the Gaussian kernel and its size).
// The notices are in engine/notices/texts/opencv.
//
// The OpenCV calls `cv` and the scorer build on, as typed-array code over single planes (row-major, one channel): the
// Gaussian kernel (sigma, ksize from sigma) and a separable blur with reflect-101 borders, Canny (aperture 3, L1), cvtColor
// BGR2GRAY. Nothing here holds more than a few planes of one channel.

import { roundHalfEven } from '@imageprep/pixels';
import { reflect101 } from './numeric.js';

export type Plane = Uint8Array | Uint16Array | Float32Array | Float64Array;
export type FloatPlane = Float32Array | Float64Array;

// ---- Gaussian blur -------------------------------------------------------------------------------------------------

/** OpenCV's `getGaussianKernel(ksize, sigma)` for sigma > 0. */
export function gaussianKernel(ksize: number, sigma: number): Float64Array {
  const k = new Float64Array(ksize);
  const center = (ksize - 1) / 2;
  const scale = -0.5 / (sigma * sigma);
  let sum = 0;
  for (let i = 0; i < ksize; i++) {
    const d = i - center;
    const v = Math.exp(scale * d * d);
    k[i] = v;
    sum += v;
  }
  for (let i = 0; i < ksize; i++) k[i] = (k[i] as number) / sum;
  return k;
}

/** The kernel size OpenCV's `GaussianBlur(img, (0, 0), sigma)` picks: 3 sigma a side for 8-bit data, 4 for floats. */
export function gaussianKsize(sigma: number, eightBit: boolean): number {
  return roundHalfEven(sigma * (eightBit ? 3 : 4) * 2 + 1) | 1;
}

/** Separable symmetric blur with reflect-101 borders; `kernel` is odd-length and symmetric. */
export function separableBlur(
  src: Plane,
  width: number,
  height: number,
  kernel: Float64Array,
  out: FloatPlane,
): FloatPlane {
  const r = (kernel.length - 1) >> 1;
  const tmp = new (out instanceof Float64Array ? Float64Array : Float32Array)(width * height);
  const padded = new Float64Array(width + 2 * r);
  const k0 = kernel[r] as number;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) padded[r + x] = src[row + x] as number;
    for (let j = 1; j <= r; j++) {
      padded[r - j] = src[row + reflect101(-j, width)] as number;
      padded[r + width - 1 + j] = src[row + reflect101(width - 1 + j, width)] as number;
    }
    for (let x = 0; x < width; x++) {
      let acc = k0 * (padded[r + x] as number);
      for (let j = 1; j <= r; j++)
        acc +=
          (kernel[r + j] as number) *
          ((padded[r + x - j] as number) + (padded[r + x + j] as number));
      tmp[row + x] = acc;
    }
  }
  const acc = new Float64Array(width);
  for (let y = 0; y < height; y++) {
    const c = y * width;
    for (let x = 0; x < width; x++) acc[x] = k0 * (tmp[c + x] as number);
    for (let j = 1; j <= r; j++) {
      const a = reflect101(y - j, height) * width;
      const b = reflect101(y + j, height) * width;
      const kj = kernel[r + j] as number;
      for (let x = 0; x < width; x++)
        acc[x] = (acc[x] as number) + kj * ((tmp[a + x] as number) + (tmp[b + x] as number));
    }
    for (let x = 0; x < width; x++) out[c + x] = acc[x] as number;
  }
  return out;
}

// ---- Canny ---------------------------------------------------------------------------------------------------------

/** OpenCV's `cvtColor(BGR2GRAY)` for one pixel (fixed point): `(B*1868 + G*9617 + R*4899 + 8192) >> 14`. */
export function grayCv(r: number, g: number, b: number): number {
  return (b * 1868 + g * 9617 + r * 4899 + 8192) >> 14;
}

/** ITU-R 601-2 luma in 16-bit fixed point (Pillow's "L"): `(R*19595 + G*38470 + B*7471 + 0x8000) >> 16`. */
export function grayPil(r: number, g: number, b: number): number {
  return (r * 19595 + g * 38470 + b * 7471 + 0x8000) >> 16;
}

/**
 * OpenCV's `Canny(gray, low, high)` with aperture 3 and the L1 gradient: Sobel, non-maximum suppression on the 22.5
 * degree sectors, then hysteresis (8-connected). Returns 255 on an edge.
 */
export function canny(
  gray: Uint8Array,
  width: number,
  height: number,
  low: number,
  high: number,
): Uint8Array {
  const n = width * height;
  const mag = new Int16Array(n); // |dx| + |dy| of 8-bit data is at most 2040
  const dxs = new Int16Array(n);
  const dys = new Int16Array(n);
  const at = (x: number, y: number): number =>
    gray[
      Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))
    ] as number;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const a = at(x - 1, y - 1);
      const b = at(x, y - 1);
      const c = at(x + 1, y - 1);
      const d = at(x - 1, y);
      const f = at(x + 1, y);
      const g = at(x - 1, y + 1);
      const h = at(x, y + 1);
      const i = at(x + 1, y + 1);
      const dx = c + 2 * f + i - (a + 2 * d + g);
      const dy = g + 2 * h + i - (a + 2 * b + c);
      const j = y * width + x;
      dxs[j] = dx;
      dys[j] = dy;
      mag[j] = Math.abs(dx) + Math.abs(dy);
    }
  }
  const TG22 = 13573;
  const m = (x: number, y: number): number =>
    x < 0 || y < 0 || x >= width || y >= height ? 0 : (mag[y * width + x] as number);
  // 0 = not an edge, 1 = candidate, 2 = edge
  const state = new Uint8Array(n);
  const stack: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const j = y * width + x;
      const v = mag[j] as number;
      if (v <= low) continue;
      const xs = dxs[j] as number;
      const ys = dys[j] as number;
      const ax = Math.abs(xs);
      const ay = Math.abs(ys) * 32768;
      const tg22x = ax * TG22;
      let keep: boolean;
      if (ay < tg22x) {
        keep = v > m(x - 1, y) && v >= m(x + 1, y);
      } else {
        const tg67x = tg22x + ax * 65536;
        if (ay > tg67x) keep = v > m(x, y - 1) && v >= m(x, y + 1);
        else {
          const s = (xs ^ ys) < 0 ? -1 : 1;
          keep = v > m(x - s, y - 1) && v > m(x + s, y + 1);
        }
      }
      if (!keep) continue;
      if (v > high) {
        state[j] = 2;
        stack.push(j);
      } else state[j] = 1;
    }
  }
  while (stack.length) {
    const j = stack.pop() as number;
    const x = j % width;
    const y = (j - x) / width;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const nx = x + ox;
        const ny = y + oy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const k = ny * width + nx;
        if (state[k] === 1) {
          state[k] = 2;
          stack.push(k);
        }
      }
    }
  }
  const out = new Uint8Array(n);
  for (let j = 0; j < n; j++) if (state[j] === 2) out[j] = 255;
  return out;
}
