// SPDX-License-Identifier: Apache-2.0 AND MIT-CMU
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright © 1997-2011 by Secret Labs AB
// SPDX-FileCopyrightText: Copyright © 1995-2011 by Fredrik Lundh and contributors
// SPDX-FileCopyrightText: Copyright © 2010 by Jeffrey 'Alex' Clark and contributors
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The bilinear resize is ported from Pillow 13.0.0: src/libImaging/Resample.c. The notices are in
// engine/notices/texts/pillow.
//
// Film grain and red-eye removal. Both keep an alpha channel unchanged and work on rows in
// blocks, so their memory stays a small multiple of the image.
import type { Raster, Rng } from './types.js';
import { bytes, joinAlpha, splitAlpha } from './raster.js';
import { forEachStrip, rowsFor } from './strips.js';
import { getEyeDetector } from './registry.js';

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

const PIL_PRECISION_BITS = 22;

/** The filter coefficients for one axis of a bilinear resize (Pillow's): [first input index, weights] per output. */
function pilBilinearCoefficients(
  inSize: number,
  outSize: number,
): { first: number; k: Int32Array }[] {
  const scale = inSize / outSize;
  const filterScale = Math.max(scale, 1);
  const support = filterScale; // bilinear support 1.0
  const out: { first: number; k: Int32Array }[] = [];
  for (let xx = 0; xx < outSize; xx++) {
    const center = (xx + 0.5) * scale;
    const min = Math.max(Math.trunc(center - support + 0.5), 0);
    const max = Math.min(Math.trunc(center + support + 0.5), inSize) - min;
    const weights = new Float64Array(max);
    let sum = 0;
    for (let x = 0; x < max; x++) {
      const d = Math.abs((x + min - center + 0.5) / filterScale);
      weights[x] = d < 1 ? 1 - d : 0;
      sum += weights[x]!;
    }
    const k = new Int32Array(max);
    for (let x = 0; x < max; x++) {
      const w = sum === 0 ? weights[x]! : weights[x]! / sum;
      // normalize_coeffs_8bpc: round half away from zero into 22-bit fixed point
      k[x] = Math.trunc(w * (1 << PIL_PRECISION_BITS) + (w < 0 ? -0.5 : 0.5));
    }
    out.push({ first: min, k });
  }
  return out;
}

/**
 * A bilinear resize of one 8-bit gray plane, after Pillow's: the coefficients in 22-bit fixed point, the horizontal
 * pass first into 8 bits, then the vertical. libvips' linear enlargement is not it (its grain is far smoother:
 * neighboring pixels correlate 0.85 against 0.55 here, at size 1.5).
 */
export function pilBilinearGray(
  src: Uint8Array,
  sw: number,
  sh: number,
  w: number,
  h: number,
): Uint8Array {
  const half = 1 << (PIL_PRECISION_BITS - 1);
  const clip = (v: number) => {
    const n = v >> PIL_PRECISION_BITS;
    return n < 0 ? 0 : n > 255 ? 255 : n;
  };
  let mid = src;
  if (w !== sw) {
    const coeffs = pilBilinearCoefficients(sw, w);
    mid = new Uint8Array(w * sh);
    for (let y = 0; y < sh; y++)
      for (let x = 0; x < w; x++) {
        const { first, k } = coeffs[x]!;
        let acc = half;
        for (let i = 0; i < k.length; i++) acc += src[y * sw + first + i]! * k[i]!;
        mid[y * w + x] = clip(acc);
      }
  }
  if (h === sh) return mid;
  const coeffs = pilBilinearCoefficients(sh, h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const { first, k } = coeffs[y]!;
    for (let x = 0; x < w; x++) {
      let acc = half;
      for (let i = 0; i < k.length; i++) acc += mid[(first + i) * w + x]! * k[i]!;
      out[y * w + x] = clip(acc);
    }
  }
  return out;
}

/**
 * `film_grain`: gaussian noise per channel (color film) or one layer shared by the three (B&W), `intensity` 0-100,
 * `grainSize` 0.5-5: above 1 the noise is drawn at a lower resolution and enlarged bilinearly, so the grain is
 * coarser. Seeded by the job's `rng` (a new baseline).
 */
export async function filmGrain(
  r: Raster,
  rng: Rng,
  intensity = 25,
  grainSize = 1.5,
  colorGrain = true,
): Promise<Raster> {
  const { rgb, alpha } = splitAlpha(r);
  const out = Uint8Array.from(bytes(rgb));
  const w = r.width;
  const h = r.height;
  const sigma = ((intensity * 2.55) / 100) * 25;
  const layers = colorGrain ? 3 : 1;

  let coarse: Uint8Array[] | null = null;
  if (grainSize > 1) {
    const sh = Math.max(1, Math.trunc(h / grainSize));
    const sw = Math.max(1, Math.trunc(w / grainSize));
    coarse = [];
    for (let l = 0; l < layers; l++) {
      const small = new Uint8Array(sw * sh);
      for (let i = 0; i < small.length; i++)
        small[i] = Math.trunc(clamp(Math.fround(rng.normal(sigma) + 128), 0, 255));
      const big = pilBilinearGray(small, sw, sh, w, h);
      coarse.push(big);
    }
  }

  await forEachStrip(rgb, rowsFor(w, 8), 0, (strip) => {
    for (let y = strip.y0; y < strip.y1; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const base = i * 3;
        const shared = colorGrain ? 0 : coarse ? coarse[0]![i]! - 128 : rng.normal(sigma);
        for (let c = 0; c < 3; c++) {
          const noise = !colorGrain ? shared : coarse ? coarse[c]![i]! - 128 : rng.normal(sigma);
          out[base + c] = Math.trunc(clamp(Math.fround(out[base + c]! + noise), 0, 255));
        }
      }
    }
  });
  return joinAlpha({ ...rgb, data: out }, alpha);
}

/**
 * `remove_red_eye`: desaturate red-dominant pixels inside each detected eye's pupil circle (the inner third of the
 * box). The eyes come from the registered detector (`cv`'s YuNet); with none registered the image is returned
 * unchanged.
 */
export async function removeRedEye(r: Raster, threshold = 0.6): Promise<Raster> {
  const detect = getEyeDetector();
  if (!detect) return r;
  const { rgb, alpha } = splitAlpha(r);
  const eyes = await detect(rgb);
  if (eyes.length === 0) return r;
  const out = Uint8Array.from(bytes(rgb));
  const w = r.width;
  const h = r.height;
  for (const [ex, ey, ew, eh] of eyes) {
    const cx = ex + (ew >> 1);
    const cy = ey + (eh >> 1);
    const radius = Math.floor(Math.min(ew, eh) / 3);
    const x0 = Math.max(cx - radius, 0);
    const y0 = Math.max(cy - radius, 0);
    const x1 = Math.min(cx + radius + 1, w);
    const y1 = Math.min(cy + radius + 1, h);
    if (x0 >= x1 || y0 >= y1) continue;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 > radius ** 2) continue;
        const p = (y * w + x) * 3;
        const red = out[p]!;
        const g = out[p + 1]!;
        const b = out[p + 2]!;
        if (Math.fround(red / Math.fround(g + b + 1e-6)) > threshold)
          out[p] = Math.trunc((g + b) / 2);
      }
    }
  }
  return joinAlpha({ ...rgb, data: out }, alpha);
}
