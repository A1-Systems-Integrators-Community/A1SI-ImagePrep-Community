// SPDX-License-Identifier: Apache-2.0 AND BSD-2-Clause AND BSD-3-Clause
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (C) 2000-2008, Intel Corporation, all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2009, Willow Garage Inc., all rights reserved.
// SPDX-FileCopyrightText: Copyright: 2009-2015 Board of Regents of the University of Wisconsin-Madison, Broad Institute of MIT and Harvard, and Max Planck Institute of Molecular Cell Biology and Genetics
// SPDX-FileCopyrightText: Copyright: 2009 Zachary Pincus
// SPDX-FileCopyrightText: Copyright: 2009 Almar Klein
// SPDX-FileCopyrightText: Copyright: 2009-2022 the scikit-image team
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Ported from OpenCV 5.1.0 (modules/imgproc/src/thresh.cpp); `sauvola` follows scikit-image 0.26.0
// (src/skimage/filters/thresholding.py, which has holders and a license of its own). The notices are in
// engine/notices/texts/opencv and engine/notices/texts/scikit-image.
//
// Binarization as the scan step calls it: OpenCV's `threshold` with Otsu, its `adaptiveThreshold` (Gaussian, C = 2) and
// scikit-image's `threshold_sauvola`. All three give 0 or 255 per sample.
import { StepError } from '@imageprep/pixels';
import { gaussianMean8, replicate } from './blur.js';

/** OpenCV's `getThreshVal_Otsu_8u`: the level that maximizes the between-class variance. */
export function otsuLevel(gray: Uint8Array): number {
  const h = new Float64Array(256);
  for (let i = 0; i < gray.length; i++) h[gray[i]!]!++;
  const scale = 1 / gray.length;
  let mu = 0;
  for (let i = 0; i < 256; i++) mu += i * h[i]!;
  mu *= scale;
  let mu1 = 0;
  let q1 = 0;
  let maxSigma = 0;
  let maxVal = 0;
  const eps = 1.1920928955078125e-7;
  for (let i = 0; i < 256; i++) {
    const p = h[i]! * scale;
    mu1 *= q1;
    q1 += p;
    const q2 = 1 - q1;
    if (Math.min(q1, q2) < eps || Math.max(q1, q2) > 1 - eps) continue;
    mu1 = (mu1 + i * p) / q1;
    const mu2 = (mu - q1 * mu1) / q2;
    const sigma = q1 * q2 * (mu1 - mu2) * (mu1 - mu2);
    if (sigma > maxSigma) {
      maxSigma = sigma;
      maxVal = i;
    }
  }
  return maxVal;
}

/** OpenCV's `threshold(gray, 0, 255, THRESH_BINARY + THRESH_OTSU)`. */
export function thresholdOtsu(gray: Uint8Array): { level: number; binary: Uint8Array } {
  const level = otsuLevel(gray);
  const binary = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) binary[i] = gray[i]! > level ? 255 : 0;
  return { level, binary };
}

/**
 * OpenCV's `adaptiveThreshold(gray, 255, ADAPTIVE_THRESH_GAUSSIAN_C, THRESH_BINARY, block, c)`: 255 where the sample is
 * above its Gaussian-weighted neighborhood mean (float kernel, replicated border, rounded to uint8) less `c`.
 */
export function adaptiveGaussian(
  gray: Uint8Array,
  width: number,
  height: number,
  block: number,
  c: number,
  signal?: AbortSignal,
): Uint8Array {
  const mean = gaussianMean8(gray, width, height, block, replicate, signal);
  const idelta = Math.ceil(c);
  const out = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) out[i] = gray[i]! - mean[i]! > -idelta ? 255 : 0;
  return out;
}

/** The index under reflect padding (no edge repeat; reflects again for a pad wider than the image). */
function npReflect(i: number, n: number): number {
  if (n === 1) return 0;
  const period = 2 * n - 2;
  let m = i % period;
  if (m < 0) m += period;
  return m < n ? m : period - m;
}

/**
 * scikit-image's `threshold_sauvola(gray, window_size=w)` (k 0.2, R half the uint8 range, 127.5) and `gray > t`.
 * Window sums are of integers, so the mean and variance are exact; an even window is refused as scikit-image refuses
 * it.
 */
export function sauvola(
  gray: Uint8Array,
  width: number,
  height: number,
  w: number,
  _signal?: AbortSignal,
): Uint8Array {
  if (w % 2 === 0) {
    throw new StepError(
      `Window size for \`threshold_sauvola\` or \`threshold_niblack\` must not be even on any dimension. Got (${w}, ${w})`,
    );
  }
  const r = w >> 1;
  const n = w * w;
  // column sums over the window's rows, updated as the window moves down
  const colSum = new Float64Array(width + 2 * r);
  const colSq = new Float64Array(width + 2 * r);
  const xi = new Int32Array(width + 2 * r);
  for (let i = 0; i < xi.length; i++) xi[i] = npReflect(i - r, width);
  const addRow = (y: number, sign: number) => {
    const o = npReflect(y, height) * width;
    for (let i = 0; i < xi.length; i++) {
      const v = gray[o + xi[i]!]!;
      colSum[i] = colSum[i]! + sign * v;
      colSq[i] = colSq[i]! + sign * v * v;
    }
  };
  for (let y = -r; y <= r; y++) addRow(y, 1);
  const out = new Uint8Array(gray.length);
  for (let y = 0; y < height; y++) {
    if (y > 0) {
      addRow(y - r - 1, -1);
      addRow(y + r, 1);
    }
    let s = 0;
    let sq = 0;
    for (let i = 0; i < w; i++) {
      s += colSum[i]!;
      sq += colSq[i]!;
    }
    for (let x = 0; x < width; x++) {
      if (x > 0) {
        s += colSum[x + w - 1]! - colSum[x - 1]!;
        sq += colSq[x + w - 1]! - colSq[x - 1]!;
      }
      const m = s / n;
      const g2 = sq / n;
      const sd = Math.sqrt(Math.max(g2 - m * m, 0));
      const t = m * (1 + 0.2 * (sd / 127.5 - 1));
      out[y * width + x] = gray[y * width + x]! > t ? 255 : 0;
    }
  }
  return out;
}
