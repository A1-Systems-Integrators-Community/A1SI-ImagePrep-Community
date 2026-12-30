// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (C) 2000, Intel Corporation, all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2013, OpenCV Foundation, all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2014, Itseez, Inc, all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2000-2008, Intel Corporation, all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2009, Willow Garage Inc., all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2015, Itseez Inc., all rights reserved.
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Ported from OpenCV 5.1.0: modules/imgproc/src/hough.cpp and, for the generator,
// modules/core/include/opencv2/core/operations.hpp. The notices are in engine/notices/texts/opencv.
//
// OpenCV's `HoughLinesProbabilistic` (`HoughLinesP`), ported line for line so the same edge map gives the same
// segments: the points are visited in the order of OpenCV's own generator (`cv::RNG` seeded with -1, a
// multiply-with-carry), the accumulator votes with float32 trigonometry rounded half to even, and each found line is
// walked in 16-bit fixed point. Output segments are [x1, y1, x2, y2], as OpenCV 5 returns them.

// CV_RNG_COEFF, 4164903690, as two 16-bit limbs
const B0 = 4164903690 % 65536;
const B1 = Math.floor(4164903690 / 65536);

/** `cv::RNG`: state = (uint32)state * 4164903690 + (state >> 32); `next()` returns the low 32 bits. */
export class CvRng {
  private hi: number;
  private lo: number;

  constructor(seedHi = 0xffffffff, seedLo = 0xffffffff) {
    this.hi = seedHi >>> 0;
    this.lo = seedLo >>> 0;
  }

  next(): number {
    // 32 x 32 -> 64-bit product of lo and the coefficient, in 16-bit limbs, plus the old high word
    const a = this.lo;
    const a0 = a & 0xffff;
    const a1 = a >>> 16;
    const p00 = a0 * B0;
    const p01 = a0 * B1;
    const p10 = a1 * B0;
    const p11 = a1 * B1;
    // low = p00 + ((p01 + p10) << 16) ; high = p11 + ((p01 + p10) >> 16) + carries
    const mid = p01 + p10; // < 2^33
    const midLo = mid % 65536;
    const midHi = Math.floor(mid / 65536);
    let low = p00 + midLo * 65536; // < 2^49
    let high = p11 + midHi + Math.floor(low / 4294967296);
    low = low % 4294967296;
    // + old high word
    low += this.hi;
    high += Math.floor(low / 4294967296);
    low = low % 4294967296;
    this.lo = low >>> 0;
    this.hi = high >>> 0;
    return this.lo;
  }

  /** `uniform(a, b)` for ints: `next() % (b - a) + a`. */
  uniform(a: number, b: number): number {
    return a === b ? a : (this.next() % (b - a)) + a;
  }
}

function cvRound(v: number): number {
  const f = Math.floor(v);
  const d = v - f;
  return d > 0.5 || (d === 0.5 && (f & 1) === 1) ? f + 1 : f;
}

export interface HoughOptions {
  rho: number;
  theta: number;
  threshold: number;
  minLineLength: number;
  maxLineGap: number;
  linesMax?: number;
  /** Not read: the loops hold no check, a cancel ends the worker. */
  signal?: AbortSignal;
}

/**
 * OpenCV's `HoughLinesP(edges, rho, theta, threshold, minLineLength=, maxLineGap=)`; `edges` is non-zero on an edge.
 */
export function houghLinesP(
  image: Uint8Array,
  width: number,
  height: number,
  opts: HoughOptions,
): Array<[number, number, number, number]> {
  const { rho, theta, threshold, minLineLength: lineLength, maxLineGap: lineGap } = opts;
  const linesMax = opts.linesMax ?? 0x7fffffff;
  const f32 = Math.fround;
  const irho = f32(1 / rho);
  let numangle = Math.floor(Math.PI / theta) + 1;
  if (numangle > 1 && Math.abs(Math.PI - (numangle - 1) * theta) < theta / 2) numangle--;
  const numrho = cvRound(((width + height) * 2 + 1) / rho);
  const accum = new Int32Array(numangle * numrho);
  const mask = new Uint8Array(width * height);
  const ttab = new Float32Array(numangle * 2);
  for (let n = 0; n < numangle; n++) {
    ttab[n * 2] = f32(Math.cos(n * theta) * irho);
    ttab[n * 2 + 1] = f32(Math.sin(n * theta) * irho);
  }
  const rhoOf = (x: number, y: number, n: number) =>
    cvRound(f32(f32(x * ttab[n * 2]!) + f32(y * ttab[n * 2 + 1]!))) + ((numrho - 1) >> 1);

  // stage 1: the non-zero points, in raster order
  let total = 0;
  for (let i = 0; i < image.length; i++) if (image[i]) total++;
  const nz = new Int32Array(total);
  let filled = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (image[y * width + x]) {
        mask[y * width + x] = 1;
        nz[filled++] = y * width + x;
      }
    }
  }
  const rng = new CvRng();
  const lines: Array<[number, number, number, number]> = [];
  const shift = 16;
  const end = [
    [0, 0],
    [0, 0],
  ] as [number, number][];
  // stage 2: the points in random order
  for (let count = nz.length; count > 0; count--) {
    const idx = rng.uniform(0, count);
    const point = nz[idx]!;
    const j = point % width;
    const i = (point - j) / width;
    nz[idx] = nz[count - 1]!;
    if (!mask[i * width + j]) continue;
    let maxVal = threshold - 1;
    let maxN = 0;
    for (let n = 0; n < numangle; n++) {
      const r = rhoOf(j, i, n);
      const val = ++accum[n * numrho + r]!;
      if (maxVal < val) {
        maxVal = val;
        maxN = n;
      }
    }
    if (maxVal < threshold) continue;

    const a = -ttab[maxN * 2 + 1]!;
    const b = ttab[maxN * 2]!;
    let x0 = j;
    let y0 = i;
    let dx0: number;
    let dy0: number;
    let xflag: boolean;
    if (Math.abs(a) > Math.abs(b)) {
      xflag = true;
      dx0 = a > 0 ? 1 : -1;
      dy0 = cvRound(f32((b * (1 << shift)) / Math.abs(a)));
      y0 = (y0 << shift) + (1 << (shift - 1));
    } else {
      xflag = false;
      dy0 = b > 0 ? 1 : -1;
      dx0 = cvRound(f32((a * (1 << shift)) / Math.abs(b)));
      x0 = (x0 << shift) + (1 << (shift - 1));
    }
    for (let k = 0; k < 2; k++) {
      let gap = 0;
      let x = x0;
      let y = y0;
      const dx = k > 0 ? -dx0 : dx0;
      const dy = k > 0 ? -dy0 : dy0;
      for (; ; x += dx, y += dy) {
        let i1: number;
        let j1: number;
        if (xflag) {
          j1 = x;
          i1 = y >> shift;
        } else {
          j1 = x >> shift;
          i1 = y;
        }
        if (j1 < 0 || j1 >= width || i1 < 0 || i1 >= height) break;
        if (mask[i1 * width + j1]) {
          gap = 0;
          end[k]![0] = j1;
          end[k]![1] = i1;
        } else if (++gap > lineGap) break;
      }
    }
    const good =
      Math.abs(end[1]![0] - end[0]![0]) >= lineLength ||
      Math.abs(end[1]![1] - end[0]![1]) >= lineLength;
    for (let k = 0; k < 2; k++) {
      let x = x0;
      let y = y0;
      const dx = k > 0 ? -dx0 : dx0;
      const dy = k > 0 ? -dy0 : dy0;
      for (; ; x += dx, y += dy) {
        let i1: number;
        let j1: number;
        if (xflag) {
          j1 = x;
          i1 = y >> shift;
        } else {
          j1 = x >> shift;
          i1 = y;
        }
        const m = i1 * width + j1;
        if (mask[m]) {
          if (good) {
            for (let n = 0; n < numangle; n++) accum[n * numrho + rhoOf(j1, i1, n)]!--;
          }
          mask[m] = 0;
        }
        if (i1 === end[k]![1] && j1 === end[k]![0]) break;
      }
    }
    if (good) {
      lines.push([end[0]![0], end[0]![1], end[1]![0], end[1]![1]]);
      if (lines.length >= linesMax) break;
    }
  }
  return lines;
}
