// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Noise reduction: bilateral, non-local means, Gaussian, median, wavelet and total variation.
// Each takes an 8-bit RGB raster (the pipeline sets an alpha channel aside) and returns a new one. An unknown method is
// bilateral, as `_step_denoise`'s `.get(method, bilateral_denoise)`.
import type { Raster } from '@imageprep/pixels';
import { bilateral8, gaussianBlur8 } from './blur.js';
import { medianBlur } from './median.js';
import { fastNlMeansColored, type NlmOptions } from './nlm.js';
import {
  checkSignal,
  getPlane,
  rgbSamples,
  setPlane,
  strengthOf,
  trunc8,
  withSamples,
} from './planes.js';
import { denoiseTvPlane, denoiseWaveletPlane } from './restoration.js';

const clip = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** `bilateral_denoise`: d 5 to 15 and both sigmas 10 to 150 from the strength. */
export function bilateralDenoise(r: Raster, strength = 50, signal?: AbortSignal): Raster {
  checkSignal(signal);
  const src = rgbSamples(r);
  const d = clip(Math.trunc(strength / 10) + 5, 5, 15);
  const sigma = clip(strength * 1.5, 10, 150);
  return withSamples(r, bilateral8(src, r.width, r.height, d, sigma, sigma, signal));
}

/** `nlm_denoise`: `fastNlMeansDenoisingColored` with h = hColor = 3 + 0.17 x strength (3 to 20), 7 and 21. */
export async function nlmDenoise(
  r: Raster,
  strength = 50,
  options: NlmOptions = {},
): Promise<Raster> {
  const src = rgbSamples(r);
  const h = clip(strength * 0.17 + 3, 3, 20);
  return withSamples(r, await fastNlMeansColored(src, r.width, r.height, h, h, options));
}

/** Each RGB channel through `fn` (one plane at a time). */
function perChannel(r: Raster, fn: (plane: Uint8Array) => Uint8Array): Raster {
  const src = rgbSamples(r);
  const n = r.width * r.height;
  const out = new Uint8Array(src.length);
  const plane = new Uint8Array(n);
  for (let c = 0; c < 3; c++) setPlane(out, fn(getPlane(src, n, 3, c, plane)), 3, c);
  return withSamples(r, out);
}

/** `gaussian_denoise`: OpenCV's `GaussianBlur` with sigma 0.5 + 0.05 x strength. */
export function gaussianDenoise(r: Raster, strength = 50): Raster {
  const sigma = Math.max(0.5, strengthOf(strength) * 0.05 + 0.5);
  return perChannel(r, (p) => gaussianBlur8(p, r.width, r.height, sigma));
}

/** `median_denoise`: OpenCV's `medianBlur` with an odd kernel of 3 to 15 from the strength. */
export function medianDenoise(r: Raster, strength = 50): Raster {
  let k = clip(Math.trunc(strength / 8) * 2 + 3, 3, 15);
  if (k % 2 === 0) k += 1;
  return perChannel(r, (p) => medianBlur(p, r.width, r.height, k));
}

/** A float denoiser of one channel plane (values 0 to 1), each channel in turn, then `clip * 255` truncated. */
function perFloatChannel(
  r: Raster,
  fn: (plane: Float32Array) => Float32Array,
  signal?: AbortSignal,
): Raster {
  const src = rgbSamples(r);
  const n = r.width * r.height;
  const out = new Uint8Array(src.length);
  const plane = new Float32Array(n);
  for (let c = 0; c < 3; c++) {
    checkSignal(signal);
    for (let i = 0, j = c; i < n; i++, j += 3) plane[i] = src[j]! / 255;
    const res = fn(plane);
    for (let i = 0, j = c; i < n; i++, j += 3) {
      const v = res[i]!;
      out[j] = trunc8((v < 0 ? 0 : v > 1 ? 1 : v) * 255);
    }
  }
  return withSamples(r, out);
}

/** `wavelet_denoise`: Haar BayesShrink, soft, sigma max(0.01, 0.002 x strength). */
export function waveletDenoise(r: Raster, strength = 50, signal?: AbortSignal): Raster {
  const sigma = Math.max(0.01, strength * 0.002);
  return perFloatChannel(
    r,
    (p) => {
      denoiseWaveletPlane(p, r.height, r.width, sigma);
      return p;
    },
    signal,
  );
}

/** `tv_denoise`: Chambolle's total variation with weight max(0.01, 0.005 x strength). */
export function tvDenoise(r: Raster, strength = 50, signal?: AbortSignal): Raster {
  const weight = Math.max(0.01, strength * 0.005);
  return perFloatChannel(
    r,
    (p) => denoiseTvPlane(p, r.height, r.width, weight, 2e-4, 200, signal),
    signal,
  );
}

/** `_step_denoise`: the method by name, bilateral for any other. */
export function denoise(
  r: Raster,
  method: unknown,
  strength: number,
  signal?: AbortSignal,
): Raster | Promise<Raster> {
  switch (method) {
    case 'nlm':
      return nlmDenoise(r, strength, { signal });
    case 'gaussian':
      return gaussianDenoise(r, strength);
    case 'median':
      return medianDenoise(r, strength);
    case 'wavelet':
      return waveletDenoise(r, strength, signal);
    case 'tv':
      return tvDenoise(r, strength, signal);
    default:
      return bilateralDenoise(r, strength, signal);
  }
}
