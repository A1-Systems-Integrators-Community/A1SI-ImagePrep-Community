// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (C) 2000-2008, Intel Corporation, all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2009, Willow Garage Inc., all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2014-2015, Itseez Inc., all rights reserved.
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Ported from OpenCV 5.1.0: modules/imgproc/src/imgwarp.cpp and undistort.simd.hpp. The notices are in
// engine/notices/texts/opencv.
//
// OpenCV's `remap` of 8-bit planes as version 5.1 runs it. With float maps, INTER_LINEAR interpolates at the exact
// position and rounds; INTER_LANCZOS4 rounds each coordinate to 1/32 pixel (`saturate_cast<int>(v * 32)`) and takes 8 x
// 8 taps from OpenCV's fixed-point table. `undistort` builds fixed-point maps (1/32 pixel), so its INTER_LINEAR uses
// 15-bit weights, `(sum + 2^14) >> 15` ('linear-fixed'). Borders: constant 0, replicate, reflect.
import { reflect } from '@imageprep/scoring';

const LIMIT32 = 2 ** 30;

export type RemapBorder = 'constant' | 'replicate' | 'reflect';

/** A map from destination pixel to source coordinate, generated a row at a time (no full-size float map is held). */
export type CoordFn = (x: number, y: number, out: Float64Array) => void;

function borderIndex(i: number, n: number, border: RemapBorder): number {
  if (i >= 0 && i < n) return i;
  if (border === 'replicate') return i < 0 ? 0 : n - 1;
  if (border === 'reflect') return reflect(i, n);
  return -1;
}

/** `saturate_cast<int>(v * 32)`: round half to even. */
export function fixed32(v: number): number {
  // saturate_cast<int>: a huge or NaN coordinate is far outside the image, never a wrapped one
  const s =
    v * 32 > LIMIT32 ? LIMIT32 : v * 32 < -LIMIT32 ? -LIMIT32 : Number.isNaN(v) ? -LIMIT32 : v * 32;
  const f = Math.floor(s);
  const d = s - f;
  return d > 0.5 || (d === 0.5 && (f & 1) === 1) ? f + 1 : f;
}

/** Bilinear sample of one 8-bit plane at 1/32-pixel fixed-point coordinates. */
export function sampleLinear(
  src: Uint8Array,
  width: number,
  height: number,
  ix: number,
  iy: number,
  border: RemapBorder,
  stride = 1,
  offset = 0,
): number {
  const x0 = ix >> 5;
  const y0 = iy >> 5;
  const fx = ix & 31;
  const fy = iy & 31;
  const w00 = (32 - fx) * (32 - fy) * 32;
  const w01 = fx * (32 - fy) * 32;
  const w10 = (32 - fx) * fy * 32;
  const w11 = fx * fy * 32;
  if (x0 >= 0 && y0 >= 0 && x0 + 1 < width && y0 + 1 < height) {
    const o = (y0 * width + x0) * stride + offset;
    const rs = width * stride;
    return (
      (w00 * src[o]! +
        w01 * src[o + stride]! +
        w10 * src[o + rs]! +
        w11 * src[o + rs + stride]! +
        16384) >>
      15
    );
  }
  if (border === 'constant' && (x0 >= width || y0 >= height || x0 + 1 < 0 || y0 + 1 < 0)) return 0;
  const xa = borderIndex(x0, width, border);
  const xb = borderIndex(x0 + 1, width, border);
  const ya = borderIndex(y0, height, border);
  const yb = borderIndex(y0 + 1, height, border);
  const at = (x: number, y: number) =>
    x < 0 || y < 0 ? 0 : src[(y * width + x) * stride + offset]!;
  return (w00 * at(xa, ya) + w01 * at(xb, ya) + w10 * at(xa, yb) + w11 * at(xb, yb) + 16384) >> 15;
}

/**
 * Bilinear sample of one 8-bit plane at a float position, as OpenCV 5 remaps with float maps and INTER_LINEAR: the
 * coordinates are used as they are (OpenCV 4 rounded them to 1/32 pixel, which OpenCV 5 still does for the fixed-point
 * maps `undistort` makes) and the result is rounded half to even. Checked sample for sample against OpenCV 5.1 (kit).
 */
export function sampleLinearFloat(
  src: Uint8Array,
  width: number,
  height: number,
  fx: number,
  fy: number,
  border: RemapBorder,
  stride = 1,
  offset = 0,
): number {
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const ax = fx - x0;
  const ay = fy - y0;
  let a: number;
  let b: number;
  let c: number;
  let d: number;
  if (x0 >= 0 && y0 >= 0 && x0 + 1 < width && y0 + 1 < height) {
    const o = (y0 * width + x0) * stride + offset;
    const rs = width * stride;
    a = src[o]!;
    b = src[o + stride]!;
    c = src[o + rs]!;
    d = src[o + rs + stride]!;
  } else {
    if (border === 'constant' && (x0 >= width || y0 >= height || x0 + 1 < 0 || y0 + 1 < 0))
      return 0;
    const xa = borderIndex(x0, width, border);
    const xb = borderIndex(x0 + 1, width, border);
    const ya = borderIndex(y0, height, border);
    const yb = borderIndex(y0 + 1, height, border);
    const at = (x: number, y: number) =>
      x < 0 || y < 0 ? 0 : src[(y * width + x) * stride + offset]!;
    a = at(xa, ya);
    b = at(xb, ya);
    c = at(xa, yb);
    d = at(xb, yb);
  }
  const v = a * (1 - ax) * (1 - ay) + b * ax * (1 - ay) + c * (1 - ax) * ay + d * ax * ay;
  return roundHalfEven(v);
}

// ---- Lanczos4: OpenCV's `initInterTab2D(INTER_LANCZOS4, fixpt=true)` --------------------------------------------

function lanczos4(x: number, out: Float64Array): void {
  const s45 = Math.SQRT1_2;
  const cs: [number, number][] = [
    [1, 0],
    [-s45, -s45],
    [0, 1],
    [s45, -s45],
    [-1, 0],
    [s45, s45],
    [0, -1],
    [-s45, s45],
  ];
  if (x < 1.1920929e-7) {
    out.fill(0);
    out[3] = 1;
    return;
  }
  const y0 = -(x + 3) * Math.PI * 0.25;
  const s0 = Math.sin(y0);
  const c0 = Math.cos(y0);
  let sum = 0;
  for (let i = 0; i < 8; i++) {
    const y = -(x + 3 - i) * Math.PI * 0.25;
    out[i] = (cs[i]![0] * s0 + cs[i]![1] * c0) / (y * y);
    sum += out[i]!;
  }
  const inv = 1 / sum;
  for (let i = 0; i < 8; i++) out[i] = Math.fround(out[i]! * inv);
}

let lanczosTab: Int16Array | null = null;

/** 32 x 32 positions, 64 taps each, in 15-bit fixed point summing to 2^15 (OpenCV's correction of the sum). */
function lanczosTable(): Int16Array {
  if (lanczosTab) return lanczosTab;
  const one = new Float64Array(32 * 8);
  const w = new Float64Array(8);
  for (let i = 0; i < 32; i++) {
    lanczos4(i / 32, w);
    one.set(w, i * 8);
  }
  const tab = new Int16Array(32 * 32 * 64);
  for (let i = 0; i < 32; i++) {
    for (let j = 0; j < 32; j++) {
      const base = (i * 32 + j) * 64;
      let isum = 0;
      for (let k1 = 0; k1 < 8; k1++) {
        const vy = one[i * 8 + k1]!;
        for (let k2 = 0; k2 < 8; k2++) {
          const v = Math.fround(vy * one[j * 8 + k2]!);
          const q = Math.max(-32768, Math.min(32767, roundHalfEven(v * 32768)));
          tab[base + k1 * 8 + k2] = q;
          isum += q;
        }
      }
      if (isum !== 32768) {
        const diff = isum - 32768;
        let mk1 = 4;
        let mk2 = 4;
        let Mk1 = 4;
        let Mk2 = 4;
        for (let k1 = 4; k1 < 6; k1++) {
          for (let k2 = 4; k2 < 6; k2++) {
            const v = tab[base + k1 * 8 + k2]!;
            if (v < tab[base + mk1 * 8 + mk2]!) {
              mk1 = k1;
              mk2 = k2;
            } else if (v > tab[base + Mk1 * 8 + Mk2]!) {
              Mk1 = k1;
              Mk2 = k2;
            }
          }
        }
        if (diff < 0) tab[base + Mk1 * 8 + Mk2] = tab[base + Mk1 * 8 + Mk2]! - diff;
        else tab[base + mk1 * 8 + mk2] = tab[base + mk1 * 8 + mk2]! - diff;
      }
    }
  }
  lanczosTab = tab;
  return tab;
}

function roundHalfEven(v: number): number {
  const f = Math.floor(v);
  const d = v - f;
  return d > 0.5 || (d === 0.5 && (f & 1) === 1) ? f + 1 : f;
}

/** Lanczos4 sample of an 8-bit interleaved image's channel at 1/32-pixel coordinates, replicated border. */
export function sampleLanczos4(
  src: Uint8Array,
  width: number,
  height: number,
  ix: number,
  iy: number,
  stride: number,
  offset: number,
): number {
  const tab = lanczosTable();
  const x0 = (ix >> 5) - 3;
  const y0 = (iy >> 5) - 3;
  const base = ((iy & 31) * 32 + (ix & 31)) * 64;
  let sum = 0;
  const inside = x0 >= 0 && y0 >= 0 && x0 + 7 < width && y0 + 7 < height;
  for (let k1 = 0; k1 < 8; k1++) {
    const yy = inside ? y0 + k1 : Math.min(height - 1, Math.max(0, y0 + k1));
    const ro = yy * width;
    for (let k2 = 0; k2 < 8; k2++) {
      const xx = inside ? x0 + k2 : Math.min(width - 1, Math.max(0, x0 + k2));
      sum += src[(ro + xx) * stride + offset]! * tab[base + k1 * 8 + k2]!;
    }
  }
  const v = (sum + 16384) >> 15;
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

/**
 * Remap every channel of an interleaved 8-bit image through `coord` (the source position of each destination
 * pixel), with the given interpolation and border. The destination has the source's size.
 */
export function remapImage(
  src: Uint8Array,
  width: number,
  height: number,
  channels: number,
  coord: CoordFn,
  interpolation: 'linear' | 'linear-fixed' | 'lanczos4',
  border: RemapBorder,
  onlyChannels?: number[],
  _signal?: AbortSignal,
): Uint8Array {
  const out = new Uint8Array(src.length);
  const xy = new Float64Array(2);
  const list = onlyChannels ?? Array.from({ length: channels }, (_, i) => i);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      coord(x, y, xy);
      const o = (y * width + x) * channels;
      if (interpolation === 'linear') {
        for (const c of list)
          out[o + c] = sampleLinearFloat(src, width, height, xy[0]!, xy[1]!, border, channels, c);
        continue;
      }
      const ix = fixed32(xy[0]!);
      const iy = fixed32(xy[1]!);
      for (const c of list) {
        out[o + c] =
          interpolation === 'linear-fixed'
            ? sampleLinear(src, width, height, ix, iy, border, channels, c)
            : sampleLanczos4(src, width, height, ix, iy, channels, c);
      }
    }
  }
  return out;
}

/**
 * OpenCV's `undistort(img, K, [k1, k2, 0, 0, 0])` with `K = [[f, 0, cx], [0, f, cy], [0, 0, 1]]`: each destination
 * pixel reads the source at the distorted position (`initUndistortRectifyMap`), bilinear, black outside the image.
 */
export function undistort(
  src: Uint8Array,
  width: number,
  height: number,
  channels: number,
  f: number,
  cx: number,
  cy: number,
  k1: number,
  k2: number,
): Uint8Array {
  const inv = 1 / f;
  return remapImage(
    src,
    width,
    height,
    channels,
    (x, y, out) => {
      const px = x * inv - cx * inv;
      const py = y * inv - cy * inv;
      const r2 = px * px + py * py;
      const kr = 1 + (k2 * r2 + k1) * r2;
      out[0] = f * (px * kr) + cx;
      out[1] = f * (py * kr) + cy;
    },
    'linear-fixed',
    'constant',
  );
}
