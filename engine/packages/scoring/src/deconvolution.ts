// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright: 2009-2022 the scikit-image team
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The two methods follow scikit-image 0.26.0: src/skimage/restoration/deconvolution.py and uft.py. The notices are in
// engine/notices/texts/scikit-image.
//
// Deconvolution sharpening: a Gaussian PSF removed by Wiener
// deconvolution (scikit-image `restoration.wiener`, balance 0.1, the Laplacian as regularizer) or by Richardson-Lucy
// (`restoration.richardson_lucy`, at most 30 iterations), tile by tile. Each 512 px tile is deconvolved with a margin of
// twice the PSF size around it and only its own pixels are kept, so the FFT's wrap-around falls in the discarded margin
// and nothing but a tile's float32 planes (a few MB) is ever in the frequency domain, at any image size. The alpha
// channel is left as it is.
//
// Both methods are circular or linear convolutions with a symmetric real PSF, so every transfer function is real.
// Richardson-Lucy's `scipy.signal.convolve(mode="same")` with the zero-padded Gaussian is done as two 1-D passes (the PSF is
// separable) when it is small, and through an FFT of the tile padded past `tile + PSF - 1` when it is large.

import { fft2Float64, fft2Planes } from './fft.js';
import { assertImage8, type Image8 } from './image8.js';

export const DECONV_TILE = 512;
/** A PSF this wide or wider is convolved through the FFT. */
const DIRECT_MAX_TAPS = 25;

export interface DeconvolutionOptions {
  sigma?: number;
  iterations?: number;
  method?: string;
  /** The tile side (512). */
  tile?: number;
}

/** The 1-D Gaussian of the 2-D PSF (`int(sigma * 6) | 1`, at least 3, normalized so the 2-D sum is 1). */
export function gaussianPsf1d(sigma: number): Float64Array {
  const size = Math.max(3, Math.trunc(sigma * 6) | 1);
  const half = Math.floor(size / 2);
  const g = new Float64Array(size);
  let sum = 0;
  for (let i = 0; i < size; i++) {
    const d = i - half;
    g[i] = Math.exp(-(d * d) / (2 * sigma * sigma));
    sum += g[i] as number;
  }
  for (let i = 0; i < size; i++) g[i] = (g[i] as number) / sum;
  return g;
}

/** `ir2tf`: the spectrum of a (separable, symmetric) impulse response placed at the origin of an `h` x `w` plane. */
function psfSpectrum(
  g: Float64Array,
  h: number,
  w: number,
): { re: Float64Array; im: Float64Array } {
  const re = new Float64Array(h * w);
  const im = new Float64Array(h * w);
  const half = g.length >> 1;
  for (let i = 0; i < g.length; i++) {
    const y = (((i - half) % h) + h) % h;
    for (let j = 0; j < g.length; j++) {
      const x = (((j - half) % w) + w) % w;
      re[y * w + x] = (re[y * w + x] as number) + (g[i] as number) * (g[j] as number);
    }
  }
  fft2Float64(re, im, h, w);
  return { re, im };
}

/** The spectrum of the Laplacian regularizer [[0, -1, 0], [-1, 4, -1], [0, -1, 0]] at the origin. */
function laplacianSpectrum(h: number, w: number): { re: Float64Array; im: Float64Array } {
  const re = new Float64Array(h * w);
  const im = new Float64Array(h * w);
  const at = (dy: number, dx: number, v: number): void => {
    const y = (dy + h) % h;
    const x = (dx + w) % w;
    re[y * w + x] = (re[y * w + x] as number) + v;
  };
  at(0, 0, 4);
  at(-1, 0, -1);
  at(1, 0, -1);
  at(0, -1, -1);
  at(0, 1, -1);
  fft2Float64(re, im, h, w);
  return { re, im };
}

interface Weights {
  re: Float32Array;
  im: Float32Array;
}

/**
 * The spectra a PSF and tile shape give, kept for the next tile of the same shape. A tile has at most four shapes (the
 * full tile, the right and bottom edges, the corner) per PSF, so a job hits a few entries again and again. Each cache
 * holds at most `WEIGHT_CACHE_BYTES` (an entry is 8 bytes a point: a 512 px Wiener tile 2 MiB, a padded
 * Richardson-Lucy tile up to about 3 MiB) and is emptied when the next entry would pass it; a worker serves one job,
 * so nothing outlives it.
 */
export const WEIGHT_CACHE_BYTES = 32 * 1024 * 1024;

export class WeightCache {
  private readonly entries = new Map<string, Weights>();
  private held = 0;

  get(key: string): Weights | undefined {
    return this.entries.get(key);
  }

  set(key: string, weights: Weights): void {
    const bytes = weights.re.byteLength + weights.im.byteLength;
    if (this.held + bytes > WEIGHT_CACHE_BYTES) {
      this.entries.clear();
      this.held = 0;
    }
    if (bytes > WEIGHT_CACHE_BYTES) return; // larger than the cache: used once, never kept
    this.entries.set(key, weights);
    this.held += bytes;
  }

  /** Bytes held, for tests. */
  get bytes(): number {
    return this.held;
  }
}

const wienerCache = new WeightCache();

function wienerWeights(g: Float64Array, h: number, w: number): Weights {
  const key = `${g.length}:${g[g.length >> 1]}:${h}x${w}`;
  const hit = wienerCache.get(key);
  if (hit) return hit;
  const H = psfSpectrum(g, h, w);
  const R = laplacianSpectrum(h, w);
  const out: Weights = { re: new Float32Array(h * w), im: new Float32Array(h * w) };
  for (let i = 0; i < h * w; i++) {
    const hr = H.re[i] as number;
    const hi = H.im[i] as number;
    const rr = R.re[i] as number;
    const ri = R.im[i] as number;
    const den = hr * hr + hi * hi + 0.1 * (rr * rr + ri * ri);
    out.re[i] = den === 0 ? 0 : hr / den;
    out.im[i] = den === 0 ? 0 : -hi / den;
  }
  wienerCache.set(key, out);
  return out;
}

/** Multiply a plane's spectrum by `weights` (complex) and return the real part of the inverse. */
function filterPlane(
  plane: Float64Array,
  h: number,
  w: number,
  weights: Weights,
  re: Float32Array,
  im: Float32Array,
): void {
  for (let i = 0; i < h * w; i++) re[i] = plane[i] as number;
  im.fill(0, 0, h * w);
  fft2Planes(re, im, h, w, false, { realInput: true });
  for (let i = 0; i < h * w; i++) {
    const a = re[i] as number;
    const b = im[i] as number;
    const wr = weights.re[i] as number;
    const wi = weights.im[i] as number;
    re[i] = a * wr - b * wi;
    im[i] = a * wi + b * wr;
  }
  fft2Planes(re, im, h, w, true, { realOutput: true });
}

function wiener(block: Float64Array, h: number, w: number, g: Float64Array): Float64Array {
  if (h < g.length || w < g.length)
    throw new RangeError('The image is too small for this deconvolution.');
  const re = new Float32Array(h * w);
  const im = new Float32Array(h * w);
  filterPlane(block, h, w, wienerWeights(g, h, w), re, im);
  const out = new Float64Array(h * w);
  for (let i = 0; i < h * w; i++) out[i] = Math.min(1, Math.max(-1, re[i] as number));
  return out;
}

/** `scipy.signal.convolve(plane, psf, mode="same")` for the separable Gaussian, zero outside the plane. */
function convolveDirect(
  src: Float64Array,
  h: number,
  w: number,
  g: Float64Array,
  out: Float64Array,
  tmp: Float64Array,
): void {
  const half = g.length >> 1;
  const taps = g.length;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const lo = x - half;
      let acc = 0;
      if (lo >= 0 && x + half < w) {
        for (let j = 0; j < taps; j++) acc += (g[j] as number) * (src[row + lo + j] as number);
      } else {
        for (let j = Math.max(0, -lo); j < taps && lo + j < w; j++)
          acc += (g[j] as number) * (src[row + lo + j] as number);
      }
      tmp[row + x] = acc;
    }
  }
  out.fill(0, 0, h * w);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let j = Math.max(0, half - y); j < taps && y + j - half < h; j++) {
      const gj = g[j] as number;
      const t = (y + j - half) * w;
      for (let x = 0; x < w; x++) out[o + x] = (out[o + x] as number) + gj * (tmp[t + x] as number);
    }
  }
}

function nextSmooth(n: number): number {
  for (let m = n; ; m++) {
    let k = m;
    for (const p of [2, 3, 5]) while (k % p === 0) k /= p;
    if (k === 1) return m;
  }
}

const rlCache = new WeightCache();
/** The two caches' held bytes (tests check the bound). */
export const weightCacheBytes = (): number => wienerCache.bytes + rlCache.bytes;

function richardsonLucy(
  block: Float64Array,
  h: number,
  w: number,
  g: Float64Array,
  iterations: number,
): Float64Array {
  const n = h * w;
  const eps = 1e-12;
  const estimate = new Float64Array(n).fill(0.5);
  const conv = new Float64Array(n);
  const ratio = new Float64Array(n);
  let convolve: (src: Float64Array, out: Float64Array) => void;
  if (g.length < DIRECT_MAX_TAPS) {
    const tmp = new Float64Array(n);
    convolve = (src, out) => convolveDirect(src, h, w, g, out, tmp);
  } else {
    const ph = nextSmooth(h + g.length - 1);
    const pw = nextSmooth(w + g.length - 1);
    const key = `${g.length}:${g[g.length >> 1]}:${ph}x${pw}`;
    let weights = rlCache.get(key);
    if (!weights) {
      const H = psfSpectrum(g, ph, pw);
      weights = { re: Float32Array.from(H.re), im: Float32Array.from(H.im) };
      rlCache.set(key, weights);
    }
    const re = new Float32Array(ph * pw);
    const im = new Float32Array(ph * pw);
    const padded = new Float64Array(ph * pw);
    convolve = (src, out) => {
      padded.fill(0);
      for (let y = 0; y < h; y++) padded.set(src.subarray(y * w, y * w + w), y * pw);
      filterPlane(padded, ph, pw, weights as Weights, re, im);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) out[y * w + x] = re[y * pw + x] as number;
    };
  }
  for (let it = 0; it < iterations; it++) {
    convolve(estimate, conv);
    for (let i = 0; i < n; i++) ratio[i] = (block[i] as number) / ((conv[i] as number) + eps);
    convolve(ratio, conv); // the PSF is its own mirror
    for (let i = 0; i < n; i++) estimate[i] = (estimate[i] as number) * (conv[i] as number);
  }
  for (let i = 0; i < n; i++) estimate[i] = Math.min(1, Math.max(-1, estimate[i] as number));
  return estimate;
}

/** `deconvolution_sharpen(img, sigma, iterations, method)`; the color channels are replaced, the alpha is kept. */
export function deconvolutionSharpen(
  img: Image8,
  options: DeconvolutionOptions = {},
  ctx?: { signal?: AbortSignal },
): Image8 {
  // The one live check: the loops below are synchronous, so nothing can abort them from inside. A cancel during them
  // ends the worker (`procs`: the host asks, then kills the process), and that is the bound.
  ctx?.signal?.throwIfAborted();
  assertImage8(img);
  const { width: w, height: h, channels: k } = img;
  const sigma = options.sigma ?? 2;
  const iterations = Math.min(options.iterations ?? 10, 30);
  const tile = options.tile ?? DECONV_TILE;
  const g = gaussianPsf1d(sigma);
  const margin = 2 * g.length;
  const out = Uint8Array.from(img.data);
  for (let y0 = 0; y0 < h; y0 += tile) {
    for (let x0 = 0; x0 < w; x0 += tile) {
      const y1 = Math.min(y0 + tile, h);
      const x1 = Math.min(x0 + tile, w);
      const py0 = Math.max(y0 - margin, 0);
      const px0 = Math.max(x0 - margin, 0);
      const py1 = Math.min(y1 + margin, h);
      const px1 = Math.min(x1 + margin, w);
      const bh = py1 - py0;
      const bw = px1 - px0;
      for (let c = 0; c < 3; c++) {
        const block = new Float64Array(bh * bw);
        for (let y = 0; y < bh; y++) {
          for (let x = 0; x < bw; x++)
            block[y * bw + x] = (img.data[((py0 + y) * w + px0 + x) * k + c] as number) / 255;
        }
        const res =
          options.method === 'rl'
            ? richardsonLucy(block, bh, bw, g, iterations)
            : wiener(block, bh, bw, g);
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const v = (res[(y - py0) * bw + (x - px0)] as number) * 255;
            out[(y * w + x) * k + c] = Math.trunc(Math.min(255, Math.max(0, v)));
          }
        }
      }
    }
  }
  img.data = out;
  return img;
}

/** The `registerStep` body for `deconvolution_sharpen` (pixels' `StepImpl` shape: raster, context, the step's options). */
export async function deconvolutionStep<R extends Image8>(
  raster: R,
  ctx: { signal?: AbortSignal },
  params: Record<string, unknown>,
): Promise<R> {
  const sigma = typeof params['sigma'] === 'number' ? params['sigma'] : 2;
  const method = typeof params['method'] === 'string' ? params['method'] : 'wiener';
  deconvolutionSharpen(raster, { sigma, method }, ctx);
  return raster;
}

/** Register this package's bodies with the pixels pipeline: `registerScoringSteps(registerStep)` from `pixels`. */
export function registerScoringSteps(
  register: (name: string, impl: typeof deconvolutionStep) => void,
): void {
  register('deconvolution_sharpen', deconvolutionStep);
}
