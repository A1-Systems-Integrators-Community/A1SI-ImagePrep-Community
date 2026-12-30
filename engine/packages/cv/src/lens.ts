// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Lens corrections: dehaze (dark channel prior), lateral chromatic aberration, vignetting, barrel
// and pincushion distortion, purple fringing. All but distortion are colour-only (RGB in, the pipeline keeps any alpha
// aside); distortion moves every channel, alpha included.
import { hsv8ToRgb, rgbToHsv8, type Raster } from '@imageprep/pixels';
import { canny } from '@imageprep/scoring';
import { bilateralFloat } from './blur.js';
import { dilateSquare, rectFilter } from './morph.js';
import { checkSignal, grayPlane, rgbSamples, samples, trunc8, withSamples } from './planes.js';
import { sampleLinearFloat, undistort } from './remap.js';

const f32 = Math.fround;

/**
 * The flat indices of the `count` largest values of `plane`, as the tail of an ascending sort would give them; among
 * values tied at the cut the highest indices are taken, so the choice is fixed.
 */
export function largestIndices(plane: Uint8Array, count: number): Int32Array {
  const hist = new Float64Array(256);
  for (let i = 0; i < plane.length; i++) hist[plane[i]!]!++;
  let above = 0;
  let cut = 255;
  while (cut > 0 && above + hist[cut]! < count) above += hist[cut--]!;
  let tiesWanted = count - above;
  const out = new Int32Array(count);
  let k = 0;
  for (let i = plane.length - 1; i >= 0; i--) {
    const v = plane[i]!;
    if (v > cut) out[k++] = i;
    else if (v === cut && tiesWanted > 0) {
      out[k++] = i;
      tiesWanted--;
    }
  }
  return out;
}

/** `dehaze`: He et al.'s dark channel prior, the transmission refined by a bilateral filter (d 9, 0.1, 20). */
export function dehaze(r: Raster, strength = 50, signal?: AbortSignal): Raster {
  checkSignal(signal);
  const src = rgbSamples(r);
  const w = r.width;
  const h = r.height;
  const n = w * h;
  let patch = Math.max(5, Math.floor(Math.min(h, w) / 50));
  if (patch % 2 === 0) patch += 1;
  // the dark channel: min over channels (in 8 bits: dividing by 255 keeps the order), eroded by the patch
  const dark = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 3) dark[i] = Math.min(src[p]!, src[p + 1]!, src[p + 2]!);
  const darkEroded = rectFilter(dark, w, h, patch, patch, false);
  checkSignal(signal);
  // atmospheric light: the mean colour of the brightest 0.1% of the dark channel, clipped to [0.1, 1]
  const bright = largestIndices(darkEroded, Math.max(1, Math.floor(n / 1000)));
  const atm = [0, 0, 0];
  for (const i of bright) for (let c = 0; c < 3; c++) atm[c]! += src[i * 3 + c]! / 255;
  for (let c = 0; c < 3; c++) atm[c] = Math.min(1, Math.max(0.1, atm[c]! / bright.length));
  // transmission: 1 - omega x the eroded dark channel of the image over the light, clipped to [0.1, 1]
  const norm = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    norm[i] = Math.min(
      src[p]! / 255 / atm[0]!,
      src[p + 1]! / 255 / atm[1]!,
      src[p + 2]! / 255 / atm[2]!,
    );
  }
  const t = rectFilter(norm, w, h, patch, patch, false);
  checkSignal(signal);
  const omega = 0.3 + (strength / 100) * 0.65;
  for (let i = 0; i < n; i++) t[i] = Math.min(1, Math.max(0.1, 1 - omega * t[i]!));
  const refined = bilateralFloat(t, w, h, 9, 0.1, 20);
  checkSignal(signal);
  const out = new Uint8Array(src.length);
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    const tt = Math.max(refined[i]!, 0.1);
    for (let c = 0; c < 3; c++) {
      const a = atm[c]!;
      out[p + c] = trunc8(((src[p + c]! / 255 - a) / tt + a) * 255);
    }
  }
  return withSamples(r, out);
}

/**
 * `remove_chromatic_aberration`: red pulled in and blue pushed out radially (up to 2 and 1.2 pixels at the corners),
 * bilinear (OpenCV 5's float path) with a reflected border. The coordinates are computed in float32.
 */
export function removeChromaticAberration(r: Raster, strength = 50, _signal?: AbortSignal): Raster {
  const src = rgbSamples(r);
  const w = r.width;
  const h = r.height;
  const out = Uint8Array.from(src);
  const cx = f32(w / 2);
  const cy = f32(h / 2);
  const sx = f32(Math.max(w / 2, 1));
  const sy = f32(Math.max(h / 2, 1));
  const scale = (strength / 100) * 2.0;
  const kr = f32(-scale);
  const kb = f32(scale * 0.6);
  for (let y = 0; y < h; y++) {
    const dy = f32(f32(y - cy) / sy);
    for (let x = 0; x < w; x++) {
      const dx = f32(f32(x - cx) / sx);
      const rad = f32(Math.sqrt(f32(f32(dx * dx) + f32(dy * dy))));
      const o = (y * w + x) * 3;
      const sr = f32(kr * rad);
      out[o] = sampleLinearFloat(
        src,
        w,
        h,
        f32(x + f32(dx * sr)),
        f32(y + f32(dy * sr)),
        'reflect',
        3,
        0,
      );
      const sb = f32(kb * rad);
      out[o + 2] = sampleLinearFloat(
        src,
        w,
        h,
        f32(x + f32(dx * sb)),
        f32(y + f32(dy * sb)),
        'reflect',
        3,
        2,
      );
    }
  }
  return withSamples(r, out);
}

/** `n` samples evenly spaced from -1 to 1: start + i x step, the last sample exactly 1. */
function linspace(n: number): Float64Array {
  const out = new Float64Array(n);
  if (n === 1) {
    out[0] = -1;
    return out;
  }
  const step = 2 / (n - 1);
  for (let i = 0; i < n; i++) out[i] = i * step + -1;
  out[n - 1] = 1;
  return out;
}

/** `correct_vignette`: multiply by 1 + 0.3 x strength / 100 x R^2 (R the normalised radius). */
export function correctVignette(r: Raster, strength = 50): Raster {
  const src = rgbSamples(r);
  const w = r.width;
  const h = r.height;
  const X = linspace(w);
  const Y = linspace(h);
  const k = (strength / 100.0) * 0.3;
  const out = new Uint8Array(src.length);
  for (let y = 0; y < h; y++) {
    const yy = Y[y]! ** 2;
    for (let x = 0; x < w; x++) {
      const R = Math.sqrt(X[x]! ** 2 + yy);
      const corr = 1.0 + k * R ** 2;
      const o = (y * w + x) * 3;
      for (let c = 0; c < 3; c++) out[o + c] = trunc8(src[o + c]! * corr);
    }
  }
  return withSamples(r, out);
}

/**
 * `correct_distortion`: OpenCV's `undistort` with focal length max(w, h), the centre at (w/2, h/2) and k1, k2; black
 * where the source runs out. Both zero returns the image itself. An alpha channel is remapped with the pixels.
 */
export function correctDistortion(r: Raster, k1 = 0, k2 = 0): Raster {
  if (k1 === 0 && k2 === 0) return r;
  const src = samples(r);
  const f = Math.max(r.width, r.height);
  return withSamples(
    r,
    undistort(src, r.width, r.height, r.channels, f, r.width / 2, r.height / 2, k1, k2),
  );
}

/**
 * `remove_purple_fringe`: near strong edges (Canny 50/150 dilated by 3), purple pixels (OpenCV hue 120 to 160,
 * saturation above 30) lose saturation by `strength` percent; the whole image goes through OpenCV's 8-bit HSV and
 * back.
 */
export function removePurpleFringe(r: Raster, strength = 50): Raster {
  const src = rgbSamples(r);
  const w = r.width;
  const h = r.height;
  const n = w * h;
  const edges = dilateSquare(canny(grayPlane(src, n, 3), w, h, 50, 150), w, h, 3);
  const factor = f32(1 - strength / 100);
  const hsv = new Uint8Array(3);
  const out = new Uint8Array(src.length);
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    rgbToHsv8(src[p]!, src[p + 1]!, src[p + 2]!, hsv);
    let s = hsv[1]!;
    const hue = hsv[0]!;
    if (hue >= 120 && hue <= 160 && s > 30 && edges[i]! > 0) s = Math.trunc(f32(s * factor));
    hsv8ToRgb(hue, s, hsv[2]!, out, p);
  }
  return withSamples(r, out);
}
