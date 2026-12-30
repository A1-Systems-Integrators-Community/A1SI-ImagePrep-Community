// SPDX-License-Identifier: Apache-2.0 AND MIT-CMU
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (c) Secret Labs AB 1997.
// SPDX-FileCopyrightText: Copyright (c) Fredrik Lundh 1996.
// SPDX-FileCopyrightText: Copyright © 1997-2011 by Secret Labs AB
// SPDX-FileCopyrightText: Copyright © 1995-2011 by Fredrik Lundh and contributors
// SPDX-FileCopyrightText: Copyright © 2010 by Jeffrey 'Alex' Clark and contributors
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `enhanceColor` follows Pillow 13.0.0: src/PIL/ImageEnhance.py and src/libImaging/Blend.c. The notices are in
// engine/notices/texts/pillow.
//
// Scanned-image fixes: despeckle, dust and scratches, moire, descreen, auto trim, binarize, color
// cast, faded photos, negatives and page curvature. Color-only steps get RGB (the pipeline sets the alpha aside);
// auto trim and dewarp handle an alpha channel themselves.
import { StepError, autoLevels, lab8ToRgb, luma, rgbToLab8, type Raster } from '@imageprep/pixels';
import { canny, clahe, fft2Planes, gaussianKernel, separableBlur } from '@imageprep/scoring';
import { gaussianBlur8 } from './blur.js';
import { medianBlur } from './median.js';
import { openCross } from './morph.js';
import {
  checkSignal,
  getPlane,
  grayPlane,
  rgbSamples,
  samples,
  sat8,
  setPlane,
  strengthOf,
  trunc8,
  withSamples,
} from './planes.js';
import { remapImage } from './remap.js';
import { adaptiveGaussian, sauvola, thresholdOtsu } from './threshold.js';

const f32 = Math.fround;
const clip = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function perChannel(r: Raster, fn: (plane: Uint8Array) => Uint8Array): Raster {
  const src = rgbSamples(r);
  const n = r.width * r.height;
  const out = new Uint8Array(src.length);
  const plane = new Uint8Array(n);
  for (let c = 0; c < 3; c++) setPlane(out, fn(getPlane(src, n, 3, c, plane)), 3, c);
  return withSamples(r, out);
}

/** `despeckle`: a median of 3 to 7, then (above strength 30) an opening by the 3 x 3 ellipse. */
export function despeckle(r: Raster, strength = 50): Raster {
  let k = clip(Math.trunc(strength / 20) * 2 + 3, 3, 7);
  if (k % 2 === 0) k += 1;
  return perChannel(r, (p) => {
    const m = medianBlur(p, r.width, r.height, k);
    return strength > 30 ? openCross(m, r.width, r.height) : m;
  });
}

/** `dust_scratch_removal`: a median of 2 x radius + 1 (3 to 21) replaces pixels that differ by more than `threshold`. */
export function dustScratchRemoval(r: Raster, radius = 3, threshold = 20): Raster {
  const src = rgbSamples(r);
  const n = r.width * r.height;
  let k = clip(Math.trunc(radius) * 2 + 1, 3, 21);
  if (k % 2 === 0) k += 1;
  const filtered = new Uint8Array(src.length);
  const plane = new Uint8Array(n);
  for (let c = 0; c < 3; c++)
    setPlane(filtered, medianBlur(getPlane(src, n, 3, c, plane), r.width, r.height, k), 3, c);
  const out = Uint8Array.from(src);
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    const d = Math.max(
      Math.abs(src[p]! - filtered[p]!),
      Math.abs(src[p + 1]! - filtered[p + 1]!),
      Math.abs(src[p + 2]! - filtered[p + 2]!),
    );
    if (d > threshold) {
      out[p] = filtered[p]!;
      out[p + 1] = filtered[p + 1]!;
      out[p + 2] = filtered[p + 2]!;
    }
  }
  return withSamples(r, out);
}

// ---- moire: a notch filter in the frequency domain ------------------------------------------------------------

function reverseRows(re: Float32Array, w: number, a: number, b: number, tmp: Float32Array): void {
  for (let i = a, j = b - 1; i < j; i++, j--) {
    tmp.set(re.subarray(i * w, i * w + w));
    re.copyWithin(i * w, j * w, j * w + w);
    re.set(tmp, j * w);
  }
}

function reverseRange(p: Float32Array, a: number, b: number): void {
  for (let i = a, j = b - 1; i < j; i++, j--) {
    const t = p[i]!;
    p[i] = p[j]!;
    p[j] = t;
  }
}

/** `np.roll` by `sy` rows and `sx` columns, in place (rotation by three reversals). */
function roll(p: Float32Array, h: number, w: number, sy: number, sx: number): void {
  const tmp = new Float32Array(w);
  const ry = ((sy % h) + h) % h;
  if (ry) {
    reverseRows(p, w, 0, h, tmp);
    reverseRows(p, w, 0, ry, tmp);
    reverseRows(p, w, ry, h, tmp);
  }
  const rx = ((sx % w) + w) % w;
  if (rx) {
    for (let y = 0; y < h; y++) {
      const o = y * w;
      reverseRange(p, o, o + w);
      reverseRange(p, o, o + rx);
      reverseRange(p, o + rx, o + w);
    }
  }
}

/**
 * `moire_removal`: per channel, the centered spectrum's periodic peaks (log magnitude above a 5-sigma blur of itself by
 * (2 - strength/100) standard deviations, between 5% and 90% of the radius) are scaled down by up to 90%, through a
 * mask blurred with sigma 2. Float32 planes, one channel at a time.
 */
export function moireRemoval(r: Raster, strength = 50, signal?: AbortSignal): Raster {
  checkSignal(signal);
  const src = rgbSamples(r);
  const w = r.width;
  const h = r.height;
  const n = w * h;
  const out = new Uint8Array(src.length);
  const cy = h >> 1;
  const cx = w >> 1;
  const minRadius = Math.min(cy, cx) * 0.05;
  const maxRadius = Math.min(cy, cx) * 0.9;
  const suppression = 1.0 - (strength / 100.0) * 0.9;
  const k5 = gaussianKernel(41, 5);
  const k2 = gaussianKernel(17, 2);
  for (let c = 0; c < 3; c++) {
    checkSignal(signal);
    const re = new Float32Array(n);
    const im = new Float32Array(n);
    for (let i = 0, j = c; i < n; i++, j += 3) re[i] = src[j]!;
    fft2Planes(re, im, h, w, false, { realInput: true });
    roll(re, h, w, cy, cx);
    roll(im, h, w, cy, cx);
    const logMag = new Float32Array(n);
    for (let i = 0; i < n; i++) logMag[i] = Math.log1p(Math.hypot(re[i]!, im[i]!));
    // diff = log_mag - blurred, kept in logMag (the blurred plane is out of scope after this block); its standard
    // deviation sets the peak threshold
    let sum = 0;
    {
      const blurred = separableBlur(logMag, w, h, k5, new Float32Array(n)) as Float32Array;
      for (let i = 0; i < n; i++) {
        const d = logMag[i]! - blurred[i]!;
        logMag[i] = d;
        sum += d;
      }
    }
    const mean = sum / n;
    let ss = 0;
    for (let i = 0; i < n; i++) ss += (logMag[i]! - mean) ** 2;
    const threshold = Math.sqrt(ss / n) * (2.0 - strength / 100.0);
    const mask = new Float32Array(n);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const dist = Math.sqrt((y - cy) ** 2 + (x - cx) ** 2);
        mask[i] = logMag[i]! > threshold && dist > minRadius && dist < maxRadius ? suppression : 1;
      }
    }
    const smooth = separableBlur(mask, w, h, k2, logMag) as Float32Array;
    for (let i = 0; i < n; i++) {
      re[i] = re[i]! * smooth[i]!;
      im[i] = im[i]! * smooth[i]!;
    }
    roll(re, h, w, -cy, -cx);
    roll(im, h, w, -cy, -cx);
    fft2Planes(re, im, h, w, true, { realOutput: true });
    for (let i = 0, j = c; i < n; i++, j += 3) out[j] = trunc8(re[i]!);
  }
  return withSamples(r, out);
}

/** `descreen`: a Gaussian low-pass (sigma 0.5 + 0.03 x strength) blended in at up to 80%. */
export function descreen(r: Raster, strength = 50): Raster {
  const s = strengthOf(strength);
  const sigma = Math.max(0.5, s * 0.03 + 0.5);
  const blend = Math.min(1.0, (s / 100.0) * 0.8);
  const a = f32(1.0 - blend);
  const b = f32(blend);
  return perChannel(r, (p) => {
    const g = gaussianBlur8(p, r.width, r.height, sigma);
    const out = new Uint8Array(p.length);
    for (let i = 0; i < p.length; i++) out[i] = sat8(f32(f32(p[i]! * a) + f32(g[i]! * b)));
    return out;
  });
}

/** A crop of an RGB or RGBA raster to [left, right) x [top, bottom). */
export function cropRaster(
  r: Raster,
  left: number,
  top: number,
  right: number,
  bottom: number,
): Raster {
  const src = samples(r);
  const c = r.channels;
  const w = right - left;
  const h = bottom - top;
  const out = new Uint8Array(w * h * c);
  for (let y = 0; y < h; y++) {
    const s = ((top + y) * r.width + left) * c;
    out.set(src.subarray(s, s + w * c), y * w * c);
  }
  return withSamples(r, out, w, h);
}

/**
 * `auto_trim`: the border color is the per-channel median of the four corners; the image is cropped to the box of
 * pixels farther than fuzz x 2.55 from it (float32 distances). Alpha is kept; an image that is
 * all border comes back as it was.
 */
export function autoTrim(r: Raster, fuzz = 10): Raster {
  const src = samples(r);
  const c = r.channels;
  const w = r.width;
  const h = r.height;
  const corners = [0, w - 1, (h - 1) * w, (h - 1) * w + w - 1];
  const border = [0, 1, 2].map((k) => {
    const v = corners.map((i) => src[i * c + k]!).sort((a, b) => a - b);
    return f32((v[1]! + v[2]!) / 2);
  });
  const limit = f32(fuzz * 2.55);
  let top = h;
  let bottom = -1;
  let left = w;
  let right = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * c;
      const d0 = f32(src[p]! - border[0]!);
      const d1 = f32(src[p + 1]! - border[1]!);
      const d2 = f32(src[p + 2]! - border[2]!);
      const d = f32(Math.sqrt(f32(f32(f32(d0 * d0) + f32(d1 * d1)) + f32(d2 * d2))));
      if (d > limit) {
        if (y < top) top = y;
        if (y > bottom) bottom = y;
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
  }
  if (bottom < 0) return r;
  return cropRaster(r, left, top, right + 1, bottom + 1);
}

/** The largest `binarize_block_size` the adaptive and Sauvola methods take (accepted.json A-C04). */
export const MAX_BINARIZE_BLOCK = 999;

/** `binarize`: Otsu, adaptive Gaussian (block made odd, at least 3, C 2) or Sauvola; the result is gray as RGB. */
export function binarize(
  r: Raster,
  method: unknown = 'otsu',
  blockSize = 11,
  signal?: AbortSignal,
): Raster {
  checkSignal(signal);
  const src = rgbSamples(r);
  if ((method === 'adaptive' || method === 'sauvola') && !Number.isInteger(blockSize)) {
    // the adaptive and Sauvola windows are whole numbers: 4.5 fails the image
    throw new StepError('binarize_block_size must be a whole number.');
  }
  if ((method === 'adaptive' || method === 'sauvola') && blockSize > MAX_BINARIZE_BLOCK) {
    // A-C04: the job's option has no upper bound of its own; the work is the window's size times the pixels
    throw new StepError(`binarize_block_size is limited to ${MAX_BINARIZE_BLOCK}.`);
  }
  const n = r.width * r.height;
  const gray = grayPlane(src, n, 3);
  let result: Uint8Array;
  if (method === 'otsu') result = thresholdOtsu(gray).binary;
  else if (method === 'adaptive') {
    let b = Math.max(3, blockSize);
    if (b % 2 === 0) b += 1;
    result = adaptiveGaussian(gray, r.width, r.height, b, 2, signal);
  } else if (method === 'sauvola') {
    result = sauvola(gray, r.width, r.height, Math.max(3, blockSize), signal);
  } else {
    throw new StepError(
      `Unknown binarization method: ${String(method)}. Use 'otsu', 'adaptive', or 'sauvola'.`,
    );
  }
  const out = new Uint8Array(n * 3);
  for (let i = 0, p = 0; i < n; i++, p += 3) out[p] = out[p + 1] = out[p + 2] = result[i]!;
  return withSamples(r, out);
}

/** `remove_color_cast`: gray world (`auto`), or fixed float32 gains for `warm` and `cool`; anything else no change. */
export function removeColorCast(r: Raster, target: unknown = 'auto'): Raster {
  const src = rgbSamples(r);
  const n = r.width * r.height;
  let gains: number[];
  if (target === 'auto') {
    const sums = [0, 0, 0];
    for (let i = 0; i < src.length; i += 3) {
      sums[0]! += src[i]!;
      sums[1]! += src[i + 1]!;
      sums[2]! += src[i + 2]!;
    }
    const overall = f32((sums[0]! + sums[1]! + sums[2]!) / (3 * n));
    gains = sums.map((s) => {
      const m = f32(s / n);
      return m > 0 ? f32(overall / m) : 1;
    });
  } else if (target === 'warm') gains = [f32(1.05), 1, f32(0.85)];
  else if (target === 'cool') gains = [f32(0.9), f32(0.95), f32(1.1)];
  else gains = [1, 1, 1];
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    for (let c = 0; c < 3; c++) out[i + c] = trunc8(f32(src[i + c]! * gains[c]!));
  }
  return withSamples(r, out);
}

/** Color boost by `factor` (Pillow's `ImageEnhance.Color`): each sample blended with the pixel's luma, in float32. */
function enhanceColor(src: Uint8Array, factor: number): Uint8Array {
  const out = new Uint8Array(src.length);
  const f = f32(factor);
  const blend = (v: number, base: number) => {
    const t = Math.trunc(f32(base + f32(f * (v - base))));
    return t <= 0 ? 0 : t >= 255 ? 255 : t;
  };
  for (let i = 0; i < src.length; i += 3) {
    const g = luma(src[i]!, src[i + 1]!, src[i + 2]!);
    out[i] = blend(src[i]!, g);
    out[i + 1] = blend(src[i + 1]!, g);
    out[i + 2] = blend(src[i + 2]!, g);
  }
  return out;
}

/**
 * `restore_faded`: autocontrast (as `pixels` does it; cutoff max(0.5, 0.02 x strength)), then above 20 CLAHE on LAB
 * lightness (clip 1.5 + 2 x strength/100, 8 x 8 tiles), then above 10 a color boost of up to 1.5.
 */
export function restoreFaded(r: Raster, strength = 50): Raster {
  rgbSamples(r);
  const cutoff = Math.max(0.5, strength * 0.02);
  let result = autoLevels(r, cutoff);
  let data = result.data as Uint8Array;
  const n = r.width * r.height;
  if (strength > 20) {
    const L = new Uint8Array(n);
    const ab = new Uint8Array(n * 2);
    const lab = new Uint8Array(3);
    for (let i = 0, p = 0; i < n; i++, p += 3) {
      rgbToLab8(data[p]!, data[p + 1]!, data[p + 2]!, lab);
      L[i] = lab[0]!;
      ab[i * 2] = lab[1]!;
      ab[i * 2 + 1] = lab[2]!;
    }
    const eq = clahe(L, r.width, r.height, 1.5 + (strength / 100.0) * 2.0, 8);
    const out = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) lab8ToRgb(eq[i]!, ab[i * 2]!, ab[i * 2 + 1]!, out, i * 3);
    data = out;
  }
  if (strength > 10) data = enhanceColor(data, 1.0 + (strength / 100.0) * 0.5);
  result = withSamples(r, data);
  return result;
}

/** `invert_negative`: 255 - v on RGB. */
export function invertNegative(r: Raster): Raster {
  const src = rgbSamples(r);
  const out = new Uint8Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = 255 - src[i]!;
  return withSamples(r, out);
}

// ---- content dewarp ----------------------------------------------------------------------------------------------

/** Least squares polynomial of `degree` through (xs, ys), as `np.polyfit` (on a centered, scaled x). */
export function polyfit(
  xs: number[],
  ys: number[],
  degree: number,
): ((x: number) => number) | null {
  const m = degree + 1;
  const xm = xs.reduce((a, b) => a + b, 0) / xs.length;
  const xsScale = Math.max(...xs.map((x) => Math.abs(x - xm))) || 1;
  const t = xs.map((x) => (x - xm) / xsScale);
  // normal equations A^T A c = A^T y, solved by Gaussian elimination with partial pivoting
  const ata = Array.from({ length: m }, () => new Float64Array(m));
  const aty = new Float64Array(m);
  for (let k = 0; k < t.length; k++) {
    const pw = new Float64Array(m);
    pw[0] = 1;
    for (let i = 1; i < m; i++) pw[i] = pw[i - 1]! * t[k]!;
    for (let i = 0; i < m; i++) {
      aty[i] = aty[i]! + pw[i]! * ys[k]!;
      for (let j = 0; j < m; j++) ata[i]![j] = ata[i]![j]! + pw[i]! * pw[j]!;
    }
  }
  for (let col = 0; col < m; col++) {
    let piv = col;
    for (let row = col + 1; row < m; row++)
      if (Math.abs(ata[row]![col]!) > Math.abs(ata[piv]![col]!)) piv = row;
    if (Math.abs(ata[piv]![col]!) < 1e-300) return null;
    [ata[col], ata[piv]] = [ata[piv]!, ata[col]!];
    [aty[col], aty[piv]] = [aty[piv]!, aty[col]!];
    for (let row = col + 1; row < m; row++) {
      const f = ata[row]![col]! / ata[col]![col]!;
      for (let j = col; j < m; j++) ata[row]![j] = ata[row]![j]! - f * ata[col]![j]!;
      aty[row] = aty[row]! - f * aty[col]!;
    }
  }
  const coef = new Float64Array(m);
  for (let i = m - 1; i >= 0; i--) {
    let s = aty[i]!;
    for (let j = i + 1; j < m; j++) s -= ata[i]![j]! * coef[j]!;
    coef[i] = s / ata[i]![i]!;
  }
  return (x: number) => {
    const u = (x - xm) / xsScale;
    let v = 0;
    for (let i = m - 1; i >= 0; i--) v = v * u + coef[i]!;
    return v;
  };
}

/**
 * `content_dewarp`: per vertical strip, the row where Canny edges are densest (smoothed by a box of h/20); a
 * polynomial through those rows; each column shifted so the curve is flat, by `strength` percent (Lanczos4, border
 * replicated; the alpha bilinear). Nothing to find returns the image as it was.
 */
export function contentDewarp(r: Raster, strength = 50, signal?: AbortSignal): Raster {
  const src = samples(r);
  const w = r.width;
  const h = r.height;
  const c = r.channels;
  if (h < 100 || w < 100) return r;
  const n = w * h;
  const edges = canny(grayPlane(src, n, c), w, h, 50, 150);
  const nStrips = Math.min(20, Math.floor(w / 50));
  if (nStrips < 4) return r;
  const stripW = Math.floor(w / nStrips);
  const L = h > 20 ? Math.floor(h / 20) : 1;
  const half = L >> 1;
  const xs: number[] = [];
  const ys: number[] = [];
  const proj = new Float64Array(h);
  for (let s = 0; s < nStrips; s++) {
    const x0 = s * stripW;
    const x1 = Math.min((s + 1) * stripW, w);
    let any = false;
    for (let y = 0; y < h; y++) {
      let sum = 0;
      for (let x = x0; x < x1; x++) sum += edges[y * w + x]!;
      proj[y] = sum;
      if (sum) any = true;
    }
    if (!any) continue;
    // np.convolve(..., mode="same") with a box of L: the window [y - L//2, y - L//2 + L)
    let best = -1;
    let bestY = 0;
    for (let y = 0; y < h; y++) {
      let acc = 0;
      for (let j = 0; j < L; j++) {
        const yy = y + j - half;
        if (yy >= 0 && yy < h) acc += proj[yy]!;
      }
      if (acc > best) {
        best = acc;
        bestY = y;
      }
    }
    xs.push(x0 + (stripW >> 1));
    ys.push(bestY);
  }
  if (xs.length < 4) return r;
  const curve = polyfit(xs, ys, xs.length < 8 ? 2 : 3);
  if (!curve) return r;
  checkSignal(signal);
  const shifts = new Float64Array(w);
  let mean = 0;
  for (let x = 0; x < w; x++) {
    shifts[x] = curve(x);
    mean += shifts[x]!;
  }
  mean /= w;
  for (let x = 0; x < w; x++) shifts[x] = f32((shifts[x]! - mean) * (strength / 100.0));
  const coord = (x: number, y: number, out: Float64Array) => {
    out[0] = x;
    out[1] = f32(y + shifts[x]!);
  };
  const color = remapImage(src, w, h, c, coord, 'lanczos4', 'replicate', [0, 1, 2], signal);
  if (c === 4) {
    const alpha = remapImage(src, w, h, c, coord, 'linear', 'replicate', [3], signal);
    for (let i = 3; i < color.length; i += 4) color[i] = alpha[i]!;
  }
  return withSamples(r, color);
}
