// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause AND MIT-CMU
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (C) 2000, Intel Corporation, all rights reserved.
// SPDX-FileCopyrightText: Copyright (c) Secret Labs AB 1997.
// SPDX-FileCopyrightText: Copyright (c) Fredrik Lundh 1996.
// SPDX-FileCopyrightText: Copyright (c) 2001-2004 by Secret Labs AB
// SPDX-FileCopyrightText: Copyright (c) 2001-2004 by Fredrik Lundh
// SPDX-FileCopyrightText: Copyright © 1997-2011 by Secret Labs AB
// SPDX-FileCopyrightText: Copyright © 1995-2011 by Fredrik Lundh and contributors
// SPDX-FileCopyrightText: Copyright © 2010 by Jeffrey 'Alex' Clark and contributors
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The enhance factors and the autocontrast follow Pillow 13.0.0 (src/PIL/ImageEnhance.py, ImageOps.py,
// src/libImaging/Blend.c), the histogram equalization OpenCV 5.1.0 (modules/imgproc/src/histogram.cpp). The notices
// are in engine/notices/texts/pillow and engine/notices/texts/opencv.
//
// Exposure, tone and color adjustments, unsharp mask and clarity.
// Each function takes an 8-bit RGB raster (the pipeline sets an alpha channel aside first) and returns a new one.
// The enhance factors and the autocontrast follow Pillow's `ImageEnhance` and `ImageOps.autocontrast` exactly (class X
// where the arithmetic is integer); the LAB and HSV steps use OpenCV's conversions (lab.ts) and agree to a level or so.
import type { Raster } from './types.js';
import { StepError } from './types.js';
import { bytes, withData } from './raster.js';
import { blurPlane, hsv8ToRgb, lab8ToRgb, rgbToHsv8, rgbToLab8 } from './lab.js';

function rgb(r: Raster): Uint8Array {
  if (r.channels !== 3)
    throw new StepError('an adjustment works on RGB: the pipeline sets the alpha channel aside');
  return bytes(r);
}

const same = (r: Raster, data: Uint8Array): Raster => withData(r, r.width, r.height, 3, data);
const clip = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** ITU-R 601-2 luma in integer arithmetic. */
export const luma = (r: number, g: number, b: number): number =>
  (r * 19595 + g * 38470 + b * 7471 + 0x8000) >> 16;

/**
 * The blend of a degenerate image with the source by `factor`: the sample is `trunc(base + f * (v - base))`, clipped.
 */
function blendWith(v: number, base: number, f: number): number {
  // the factor and the blend are computed in float32
  const t = Math.trunc(Math.fround(base + Math.fround(Math.fround(f) * (v - base))));
  return t <= 0 ? 0 : t >= 255 ? 255 : t;
}

const factorOf = (amount: number) => clip(1 + amount / 100, 0, 2);

/** `brightness`: -100 to +100 maps to a factor 0 to 2 (a blend with black). */
export function brightness(r: Raster, amount: number): Raster {
  const f = factorOf(amount);
  const src = rgb(r);
  const out = new Uint8Array(src.length);
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) lut[v] = blendWith(v, 0, f);
  for (let i = 0; i < src.length; i++) out[i] = lut[src[i]!]!;
  return same(r, out);
}

/** `contrast` (`ImageEnhance.Contrast`): blends with the mean luma of the image, rounded. */
export function contrast(r: Raster, amount: number): Raster {
  const f = factorOf(amount);
  const src = rgb(r);
  let sum = 0;
  const n = r.width * r.height;
  for (let i = 0; i < src.length; i += 3) sum += luma(src[i]!, src[i + 1]!, src[i + 2]!);
  const mean = Math.trunc(sum / n + 0.5);
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) lut[v] = blendWith(v, mean, f);
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = lut[src[i]!]!;
  return same(r, out);
}

/** `saturation` (`ImageEnhance.Color`): blends each pixel with its own luma. */
export function saturation(r: Raster, amount: number): Raster {
  const f = factorOf(amount);
  const src = rgb(r);
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    const g = luma(src[i]!, src[i + 1]!, src[i + 2]!);
    out[i] = blendWith(src[i]!, g, f);
    out[i + 1] = blendWith(src[i + 1]!, g, f);
    out[i + 2] = blendWith(src[i + 2]!, g, f);
  }
  return same(r, out);
}

/** `exposure`: stops of exposure, -5 to +5, as a float32 multiply. */
export function exposure(r: Raster, ev: number): Raster {
  const m = Math.fround(2 ** clip(ev, -5, 5));
  const src = rgb(r);
  const out = new Uint8Array(src.length);
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) lut[v] = Math.trunc(clip(Math.fround(v * m), 0, 255));
  for (let i = 0; i < src.length; i++) out[i] = lut[src[i]!]!;
  return same(r, out);
}

/** `gamma_correction` by lookup table: `(i / 255) ** gamma * 255`, truncated. */
export function gammaCorrection(r: Raster, gamma: number): Raster {
  const g = clip(gamma, 0.1, 10);
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) lut[i] = Math.trunc((i / 255) ** g * 255);
  const src = rgb(r);
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = lut[src[i]!]!;
  return same(r, out);
}

function histogram(values: Uint8Array, stride: number, offset: number, gray?: boolean): number[] {
  const h = new Array<number>(256).fill(0);
  if (gray) {
    for (let i = 0; i < values.length; i += 3)
      h[luma(values[i]!, values[i + 1]!, values[i + 2]!)]!++;
  } else {
    for (let i = offset; i < values.length; i += stride) h[values[i]!]!++;
  }
  return h;
}

/** The autocontrast lookup table for one histogram. */
export function autocontrastLut(hist: number[], cutoff: number): number[] {
  const h = [...hist];
  if (cutoff) {
    const n = h.reduce((a, b) => a + b, 0);
    let cut = Math.trunc(Math.floor((n * cutoff) / 100));
    for (let lo = 0; lo < 256; lo++) {
      if (cut > h[lo]!) {
        cut -= h[lo]!;
        h[lo] = 0;
      } else {
        h[lo]! -= cut;
        cut = 0;
      }
      if (cut <= 0) break;
    }
    cut = Math.trunc(Math.floor((n * cutoff) / 100));
    for (let hi = 255; hi >= 0; hi--) {
      if (cut > h[hi]!) {
        cut -= h[hi]!;
        h[hi] = 0;
      } else {
        h[hi]! -= cut;
        cut = 0;
      }
      if (cut <= 0) break;
    }
  }
  let lo = 0;
  while (lo < 256 && !h[lo]) lo++;
  if (lo === 256) lo = 255;
  let hi = 255;
  while (hi > 0 && !h[hi]) hi--;
  const lut: number[] = [];
  if (hi <= lo) {
    for (let i = 0; i < 256; i++) lut.push(i);
  } else {
    const scale = 255 / (hi - lo);
    const offset = -lo * scale;
    for (let ix = 0; ix < 256; ix++) lut.push(clip(Math.trunc(ix * scale + offset), 0, 255));
  }
  return lut;
}

/** `auto_levels`: stretch each channel's histogram, clipping `cutoff` percent from both ends. */
export function autoLevels(r: Raster, cutoff = 0.5): Raster {
  const c = clip(cutoff, 0, 49);
  const src = rgb(r);
  const luts = [0, 1, 2].map((k) => autocontrastLut(histogram(src, 3, k), c));
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    out[i] = luts[0]![src[i]!]!;
    out[i + 1] = luts[1]![src[i + 1]!]!;
    out[i + 2] = luts[2]![src[i + 2]!]!;
  }
  return same(r, out);
}

/** `auto_contrast` (`preserve_tone`): one table from the luma histogram, applied to every channel. */
export function autoContrast(r: Raster, cutoff = 0.5): Raster {
  const c = clip(cutoff, 0, 49);
  const src = rgb(r);
  const lut = autocontrastLut(histogram(src, 3, 0, true), c);
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = lut[src[i]!]!;
  return same(r, out);
}

/** `auto_white_balance`: the gray-world assumption (each channel's mean scaled to the overall mean). */
export function autoWhiteBalance(r: Raster): Raster {
  const src = rgb(r);
  const sums = [0, 0, 0];
  for (let i = 0; i < src.length; i += 3) {
    sums[0]! += src[i]!;
    sums[1]! += src[i + 1]!;
    sums[2]! += src[i + 2]!;
  }
  const n = r.width * r.height;
  const overall = (sums[0]! + sums[1]! + sums[2]!) / (3 * n);
  const luts = sums.map((s) => {
    const mean = s / n;
    const scale = mean > 0 ? Math.fround(overall / mean) : 1;
    const lut = new Uint8Array(256);
    for (let v = 0; v < 256; v++) lut[v] = Math.trunc(clip(Math.fround(v * scale), 0, 255));
    return lut;
  });
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    out[i] = luts[0]![src[i]!]!;
    out[i + 1] = luts[1]![src[i + 1]!]!;
    out[i + 2] = luts[2]![src[i + 2]!]!;
  }
  return same(r, out);
}

/** Run `fn` on each pixel's 8-bit LAB and write the RGB back (L is changed, a and b are kept). */
function mapLab(r: Raster, fn: (lab: Uint8Array, i: number) => void): Raster {
  const src = rgb(r);
  const out = new Uint8Array(src.length);
  const lab = new Uint8Array(3);
  for (let p = 0; p < src.length; p += 3) {
    rgbToLab8(src[p]!, src[p + 1]!, src[p + 2]!, lab);
    fn(lab, p / 3);
    lab8ToRgb(lab[0]!, lab[1]!, lab[2]!, out, p);
  }
  return same(r, out);
}

/** `shadows_highlights`: lift dark and recover bright luminance independently, in LAB. */
export function shadowsHighlights(r: Raster, shadows = 0, highlights = 0): Raster {
  if (shadows === 0 && highlights === 0) return r;
  return mapLab(r, (lab) => {
    let l = lab[0]!;
    if (shadows !== 0) l += clip((128 - l) / 128, 0, 1) * (shadows / 100) * 50;
    if (highlights !== 0) l += clip((l - 128) / 127, 0, 1) * (highlights / 100) * 50;
    lab[0] = Math.trunc(clip(l, 0, 255));
  });
}

/** `histogram_equalization` on the L channel (OpenCV's equalizeHist). */
export function histogramEqualization(r: Raster): Raster {
  const src = rgb(r);
  const n = r.width * r.height;
  const hist = new Array<number>(256).fill(0);
  const lab = new Uint8Array(3);
  for (let p = 0; p < src.length; p += 3) {
    rgbToLab8(src[p]!, src[p + 1]!, src[p + 2]!, lab);
    hist[lab[0]!]!++;
  }
  let i = 0;
  while (!hist[i]) i++;
  const lut = new Uint8Array(256);
  if (hist[i] === n) {
    lut.fill(i);
  } else {
    const scale = Math.fround(255 / (n - hist[i]!));
    let sum = 0;
    for (i++; i < 256; i++) {
      sum += hist[i]!;
      lut[i] = clip(Math.round(Math.fround(sum * scale)), 0, 255);
    }
  }
  return mapLab(r, (l) => {
    l[0] = lut[l[0]!]!;
  });
}

export const TONE_PRESETS: Readonly<Record<string, ReadonlyArray<readonly [number, number]>>> = {
  s_curve: [
    [0, 0],
    [64, 48],
    [128, 140],
    [192, 210],
    [255, 255],
  ],
  brighten_shadows: [
    [0, 0],
    [48, 72],
    [128, 140],
    [255, 255],
  ],
  darken_highlights: [
    [0, 0],
    [128, 118],
    [200, 170],
    [255, 240],
  ],
  high_contrast: [
    [0, 0],
    [48, 20],
    [128, 128],
    [208, 235],
    [255, 255],
  ],
  low_contrast: [
    [0, 30],
    [128, 128],
    [255, 225],
  ],
};

/** `np.interp(arange(256), xp, fp)` truncated to uint8. */
export function toneLut(points: ReadonlyArray<readonly [number, number]>): Uint8Array {
  const pts = [...points].sort((a, b) => a[0] - b[0]);
  if (pts[0]![0] !== 0) pts.unshift([0, 0]);
  if (pts[pts.length - 1]![0] !== 255) pts.push([255, 255]);
  const lut = new Uint8Array(256);
  let seg = 0;
  for (let x = 0; x < 256; x++) {
    while (seg < pts.length - 2 && x > pts[seg + 1]![0]) seg++;
    const [x0, y0] = pts[seg]!;
    const [x1, y1] = pts[seg + 1]!;
    const y = x1 === x0 ? y1 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    lut[x] = clip(Math.trunc(y), 0, 255);
  }
  return lut;
}

/** `tone_curve`: a preset's curve applied to the luminance channel only. */
export function toneCurve(r: Raster, preset: string): Raster {
  const points = TONE_PRESETS[preset];
  if (!points) return r;
  const lut = toneLut(points);
  return mapLab(r, (l) => {
    l[0] = lut[l[0]!]!;
  });
}

/** `vibrance`: boost less-saturated colors more (HSV, OpenCV's 8-bit hue range). */
export function vibrance(r: Raster, amount: number): Raster {
  if (amount === 0) return r;
  const src = rgb(r);
  const out = new Uint8Array(src.length);
  const hsv = new Uint8Array(3);
  const k = (amount / 100) * 80;
  for (let p = 0; p < src.length; p += 3) {
    rgbToHsv8(src[p]!, src[p + 1]!, src[p + 2]!, hsv);
    const s = hsv[1]!;
    hsv8ToRgb(hsv[0]!, Math.trunc(clip(s + k * (1 - s / 255), 0, 255)), hsv[2]!, out, p);
  }
  return same(r, out);
}

/** `color_temperature`: warm adds red and removes blue, cool the reverse, up to 30 levels. */
export function colorTemperature(r: Raster, temperature: number): Raster {
  if (temperature === 0) return r;
  const shift = Math.fround((temperature / 100) * 30);
  const src = rgb(r);
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    out[i] = Math.trunc(clip(Math.fround(src[i]! + shift), 0, 255));
    out[i + 1] = src[i + 1]!;
    out[i + 2] = Math.trunc(clip(Math.fround(src[i + 2]! - shift), 0, 255));
  }
  return same(r, out);
}

/** `tint`: the green-magenta axis, up to 25 levels of green. */
export function tint(r: Raster, amount: number): Raster {
  if (amount === 0) return r;
  const shift = Math.fround((amount / 100) * 25);
  const src = rgb(r);
  const out = Uint8Array.from(src);
  for (let i = 1; i < src.length; i += 3)
    out[i] = Math.trunc(clip(Math.fround(src[i]! - shift), 0, 255));
  return same(r, out);
}

/** The L plane (8-bit LAB, as float32) of an RGB raster, and the a and b planes. */
function labPlanes(src: Uint8Array, n: number): { l: Float32Array; a: Uint8Array; b: Uint8Array } {
  const l = new Float32Array(n);
  const a = new Uint8Array(n);
  const b = new Uint8Array(n);
  const lab = new Uint8Array(3);
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    rgbToLab8(src[p]!, src[p + 1]!, src[p + 2]!, lab);
    l[i] = lab[0]!;
    a[i] = lab[1]!;
    b[i] = lab[2]!;
  }
  return { l, a, b };
}

function fromPlanes(r: Raster, l: Float32Array, a: Uint8Array, b: Uint8Array): Raster {
  const out = new Uint8Array(l.length * 3);
  for (let i = 0, p = 0; i < l.length; i++, p += 3)
    lab8ToRgb(Math.trunc(clip(l[i]!, 0, 255)), a[i]!, b[i]!, out, p);
  return same(r, out);
}

/** `unsharp_mask`: `amount` 0-500 (100 is normal), `radius` the blur's sigma, `threshold` the least detail sharpened. */
export async function unsharpMask(
  r: Raster,
  amount = 100,
  radius = 2,
  threshold = 0,
): Promise<Raster> {
  const src = rgb(r);
  const n = r.width * r.height;
  const { l, a, b } = labPlanes(src, n);
  const blurred = blurPlane(l, r.width, r.height, Math.max(0.1, radius));
  const factor = amount / 100;
  for (let i = 0; i < n; i++) {
    let detail = l[i]! - blurred[i]!;
    if (threshold > 0 && !(Math.abs(detail) > threshold)) detail = 0;
    l[i] = l[i]! + detail * factor;
  }
  return fromPlanes(r, l, a, b);
}

/** `clarity`: a large-radius unsharp mask on luminance (midtone local contrast), -100 to +100. */
export async function clarity(r: Raster, amount = 50): Promise<Raster> {
  if (amount === 0) return r;
  const src = rgb(r);
  const n = r.width * r.height;
  const { l, a, b } = labPlanes(src, n);
  const blurred = blurPlane(l, r.width, r.height, Math.max(20, Math.min(r.width, r.height) * 0.02));
  const factor = (amount / 100) * 0.8;
  for (let i = 0; i < n; i++) l[i] = l[i]! + (l[i]! - blurred[i]!) * factor;
  return fromPlanes(r, l, a, b);
}
