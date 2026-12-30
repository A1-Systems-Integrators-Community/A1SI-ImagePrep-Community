// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause AND MIT
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright: 2009-2022 the scikit-image team
// SPDX-FileCopyrightText: Copyright (c) 2006-2012 Filip Wasilewski <http://en.ig.ma/>
// SPDX-FileCopyrightText: Copyright (c) 2012-     The PyWavelets Developers <https://github.com/PyWavelets/pywt>
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Follows scikit-image 0.26.0 (src/skimage/metrics, restoration/_denoise.py, exposure/exposure.py); the filter is
// from PyWavelets (pywt/_extensions/c/wavelets_coeffs.template.h). The notices are in
// engine/notices/texts/scikit-image and engine/notices/texts/pywavelets.
//
// Quality validation: SSIM, PSNR, a wavelet noise estimate and a low-contrast check, four
// scikit-image definitions written out: `structural_similarity` (uniform 7x7 window, sample covariance, data range
// 255), `peak_signal_noise_ratio`, `restoration.estimate_sigma` (db2 detail band, median absolute deviation) and
// `exposure.is_low_contrast`. All work on 8-bit images, one channel at a time, in O(width) extra memory for SSIM.

import { roundToDigits } from '@imageprep/pixels';
import { reflect, percentileSorted } from './numeric.js';

export interface Rgb8 {
  width: number;
  height: number;
  /** 1 (gray), 3 or 4 (alpha ignored). */
  channels: 1 | 3 | 4;
  data: Uint8Array;
}

const MIN_SSIM_DIM = 7;

function sample(img: Rgb8, i: number, c: number): number {
  return img.data[i * img.channels + (img.channels === 1 ? 0 : c)] as number;
}

/** Both images cropped to their common top-left area (`_match_sizes`). */
function common(a: Rgb8, b: Rgb8): { w: number; h: number } {
  return { w: Math.min(a.width, b.width), h: Math.min(a.height, b.height) };
}

export function computeSsim(a: Rgb8, b: Rgb8): number {
  const { w, h } = common(a, b);
  if (h < MIN_SSIM_DIM || w < MIN_SSIM_DIM) return 1;
  let win = Math.min(MIN_SSIM_DIM, h, w);
  if (win % 2 === 0) win -= 1;
  if (win < 3) return 1;
  const np = win * win;
  const covNorm = np / (np - 1);
  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;
  const pad = (win - 1) >> 1;
  const outW = w - 2 * pad;
  const outH = h - 2 * pad;
  let total = 0;
  for (let c = 0; c < 3; c++) {
    // column sums over the window's rows, slid down one row at a time: x, y, xx, yy, xy
    const cs = [0, 1, 2, 3, 4].map(() => new Float64Array(w));
    const add = (row: number, sign: number): void => {
      for (let x = 0; x < w; x++) {
        const i = row * a.width + x;
        const j = row * b.width + x;
        const p = sample(a, i, c);
        const q = sample(b, j, c);
        (cs[0] as Float64Array)[x] = (cs[0] as Float64Array)[x]! + sign * p;
        (cs[1] as Float64Array)[x] = (cs[1] as Float64Array)[x]! + sign * q;
        (cs[2] as Float64Array)[x] = (cs[2] as Float64Array)[x]! + sign * p * p;
        (cs[3] as Float64Array)[x] = (cs[3] as Float64Array)[x]! + sign * q * q;
        (cs[4] as Float64Array)[x] = (cs[4] as Float64Array)[x]! + sign * p * q;
      }
    };
    for (let r = 0; r < win - 1; r++) add(r, 1);
    let sum = 0;
    for (let y = 0; y < outH; y++) {
      add(y + win - 1, 1);
      const acc = [0, 0, 0, 0, 0];
      for (let x = 0; x < win - 1; x++)
        for (let k = 0; k < 5; k++)
          acc[k] = (acc[k] as number) + ((cs[k] as Float64Array)[x] as number);
      for (let x = 0; x < outW; x++) {
        for (let k = 0; k < 5; k++)
          acc[k] = (acc[k] as number) + ((cs[k] as Float64Array)[x + win - 1] as number);
        const ux = (acc[0] as number) / np;
        const uy = (acc[1] as number) / np;
        const vx = covNorm * ((acc[2] as number) / np - ux * ux);
        const vy = covNorm * ((acc[3] as number) / np - uy * uy);
        const vxy = covNorm * ((acc[4] as number) / np - ux * uy);
        sum += ((2 * ux * uy + c1) * (2 * vxy + c2)) / ((ux * ux + uy * uy + c1) * (vx + vy + c2));
        for (let k = 0; k < 5; k++)
          acc[k] = (acc[k] as number) - ((cs[k] as Float64Array)[x] as number);
      }
      add(y, -1);
    }
    total += sum / (outW * outH);
  }
  return total / 3;
}

export function computePsnr(a: Rgb8, b: Rgb8): number {
  const { w, h } = common(a, b);
  let sq = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        const d = sample(a, y * a.width + x, c) - sample(b, y * b.width + x, c);
        sq += d * d;
      }
    }
  }
  if (sq === 0) return Number.POSITIVE_INFINITY;
  const mse = sq / (w * h * 3);
  return 10 * Math.log10((255 * 255) / mse);
}

// db2 analysis filters (PyWavelets `Wavelet('db2')`)
const DB2_HI = [
  -0.48296291314453416, 0.8365163037378079, -0.2241438680420134, -0.12940952255126037,
];
const NORM_PPF_75 = 0.6744897501960817;

/**
 * One channel's `estimate_sigma`: the db2 diagonal detail coefficients (symmetric extension), MAD over the nonzero ones.
 * The coefficients go into one buffer of the band's size, allocated once and sorted in place: about 2 bytes per source
 * pixel. Float64 (float32 would move the median by a part in 10^7, enough to change the stored
 * value's fourth decimal now and then); the three channels share it.
 */
function sigmaOfPlane(img: Rgb8, c: number, scratch: Float64Array): number {
  const h = img.height;
  const w = img.width;
  const oh = Math.floor((h + 3) / 2);
  const ow = Math.floor((w + 3) / 2);
  const coeffs = scratch; // sigmaBandSize(w, h) long
  let count = 0;
  const cols = new Int32Array(ow * 4);
  for (let b = 0; b < ow; b++)
    for (let j = 0; j < 4; j++) cols[b * 4 + j] = reflect(2 * b + 1 - j, w);
  for (let a = 0; a < oh; a++) {
    const rows = [0, 1, 2, 3].map((i) => reflect(2 * a + 1 - i, h) * w);
    for (let b = 0; b < ow; b++) {
      let acc = 0;
      for (let i = 0; i < 4; i++) {
        let row = 0;
        for (let j = 0; j < 4; j++)
          row +=
            (DB2_HI[j] as number) *
            sample(img, (rows[i] as number) + (cols[b * 4 + j] as number), c);
        acc += (DB2_HI[i] as number) * row;
      }
      if (acc !== 0) coeffs[count++] = Math.abs(acc);
    }
  }
  if (count === 0) return Number.NaN;
  const sorted = coeffs.subarray(0, count).sort();
  return percentileSorted(sorted, 50) / NORM_PPF_75;
}

/** The number of coefficients `sigmaOfPlane` can keep: `(h + 3) // 2` by `(w + 3) // 2`. */
export const sigmaBandSize = (width: number, height: number): number =>
  Math.floor((height + 3) / 2) * Math.floor((width + 3) / 2);

export function estimateNoiseLevel(img: Rgb8): number {
  if (img.height < 3 || img.width < 3) return 0;
  const scratch = new Float64Array(sigmaBandSize(img.width, img.height));
  const sigmas = [0, 1, 2].map((c) => sigmaOfPlane(img, c, scratch));
  const mean = sigmas.reduce((x, y) => x + y, 0) / 3;
  return Number.isNaN(mean) ? 0 : mean;
}

/** `is_low_contrast(rgb, fraction_threshold)`: the 1st to 99th percentile span of the gray image (0-1) over 2. */
export function checkLowContrast(img: Rgb8, fractionThreshold = 0.05): boolean {
  const n = img.width * img.height;
  // rgb2gray: 0.2125 R + 0.7154 G + 0.0721 B on 0-1 floats
  const gray = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    gray[i] =
      (0.2125 * sample(img, i, 0) + 0.7154 * sample(img, i, 1) + 0.0721 * sample(img, i, 2)) / 255;
  }
  const sorted = gray.sort();
  const ratio = (percentileSorted(sorted, 99) - percentileSorted(sorted, 1)) / 2;
  return ratio < fractionThreshold;
}

export interface QualityMetrics {
  ssim: number;
  psnr: number | null;
  psnr_infinite: boolean;
  noise_original: number;
  noise_processed: number;
  low_contrast: boolean;
  passed: boolean;
  failures: string[];
}

// round to d places, ties to even
const r = roundToDigits;
/** `x` with `d` decimals, ties to even. */
const fmt = (x: number, d: number): string => r(x, d).toFixed(d);

/** `validate_quality(original, processed, min_ssim, min_psnr)`: the metrics, rounded as they are stored. */
export function validateQuality(
  original: Rgb8,
  processed: Rgb8,
  minSsim = 0.65,
  minPsnr = 20,
): QualityMetrics {
  const failures: string[] = [];
  const ssim = computeSsim(original, processed);
  const psnr = computePsnr(original, processed);
  const noiseOriginal = estimateNoiseLevel(original);
  const noiseProcessed = estimateNoiseLevel(processed);
  const lowContrast = checkLowContrast(processed);
  if (ssim < minSsim) failures.push(`SSIM ${fmt(ssim, 4)} below minimum ${fmt(minSsim, 2)}`);
  if (psnr < minPsnr) failures.push(`PSNR ${fmt(psnr, 2)} dB below minimum ${fmt(minPsnr, 1)} dB`);
  return {
    ssim: r(ssim, 6),
    psnr: Number.isFinite(psnr) ? r(psnr, 4) : null,
    psnr_infinite: !Number.isFinite(psnr),
    noise_original: r(noiseOriginal, 4),
    noise_processed: r(noiseProcessed, 4),
    low_contrast: lowContrast,
    passed: failures.length === 0,
    failures,
  };
}
