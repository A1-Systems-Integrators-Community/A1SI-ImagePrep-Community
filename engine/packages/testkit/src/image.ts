// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright: 2009-2022 the scikit-image team
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The SSIM follows scikit-image 0.26.0: src/skimage/metrics/_structural_similarity.py. The notices are in
// engine/notices/texts/scikit-image.
//
// Image decoding and the pixel metrics of the golden comparison. Everything is compared as 8-bit RGBA.
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';

export interface Raster {
  width: number;
  height: number;
  /** RGBA, 8 bit, row by row. */
  data: Uint8Array;
}

export type Decoder = (bytes: Uint8Array) => Raster;

export type ImageFormat = 'png' | 'jpeg' | 'webp' | 'tiff' | 'bmp' | 'unknown';

export function sniffFormat(b: Uint8Array): ImageFormat {
  const at = (i: number, s: string) => s.split('').every((c, k) => b[i + k] === c.charCodeAt(0));
  if (b[0] === 0x89 && at(1, 'PNG')) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpeg';
  if (at(0, 'RIFF') && at(8, 'WEBP')) return 'webp';
  if ((at(0, 'II') && b[2] === 42) || (at(0, 'MM') && b[3] === 42)) return 'tiff';
  if (at(0, 'BM')) return 'bmp';
  return 'unknown';
}

const decoders = new Map<ImageFormat, Decoder>([
  [
    'png',
    (bytes) => {
      const png = PNG.sync.read(Buffer.from(bytes));
      return { width: png.width, height: png.height, data: new Uint8Array(png.data) };
    },
  ],
  [
    'jpeg',
    (bytes) => {
      const out = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
      return { width: out.width, height: out.height, data: new Uint8Array(out.data) };
    },
  ],
]);

/** Add a decoder for a format the kit does not read itself (WebP, AVIF, TIFF: the engine's own `pixels` package). */
export function registerDecoder(format: ImageFormat, decoder: Decoder): void {
  decoders.set(format, decoder);
}

export function decodeImage(bytes: Uint8Array): Raster {
  const format = sniffFormat(bytes);
  const decoder = decoders.get(format);
  if (!decoder) {
    throw new Error(
      `no decoder for ${format}: store a lossless PNG reference beside the golden or registerDecoder()`,
    );
  }
  return decoder(bytes);
}

export function encodePng(raster: Raster): Uint8Array {
  const png = new PNG({ width: raster.width, height: raster.height });
  png.data = Buffer.from(raster.data);
  return new Uint8Array(PNG.sync.write(png));
}

export interface Metrics {
  meanAbs: number;
  maxAbs: number;
  ssim: number;
  differingPixels: number;
}

function hasAlpha(r: Raster): boolean {
  for (let i = 3; i < r.data.length; i += 4) if (r.data[i] !== 255) return true;
  return false;
}

/**
 * Mean and maximum absolute difference over the compared channels, and SSIM as scikit-image computes it (uniform 7x7
 * window, sample covariance, data range 255, mean over the windows that fit), averaged over the channels. The channels
 * are R, G and B, and A when either image has transparency. Sizes must be equal.
 */
export function compareRasters(a: Raster, b: Raster): Metrics {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`sizes differ: ${a.width}x${a.height} against ${b.width}x${b.height}`);
  }
  const channels = hasAlpha(a) || hasAlpha(b) ? [0, 1, 2, 3] : [0, 1, 2];
  const pixels = a.width * a.height;
  let sum = 0;
  let max = 0;
  let differing = 0;
  for (let p = 0; p < pixels; p++) {
    let any = false;
    for (const c of channels) {
      const d = Math.abs(a.data[p * 4 + c]! - b.data[p * 4 + c]!);
      sum += d;
      if (d > max) max = d;
      if (d) any = true;
    }
    if (any) differing++;
  }
  const ssim = channels.reduce((acc, c) => acc + channelSsim(a, b, c), 0) / channels.length;
  return {
    meanAbs: pixels ? sum / (pixels * channels.length) : 0,
    maxAbs: max,
    ssim,
    differingPixels: differing,
  };
}

function channelSsim(a: Raster, b: Raster, channel: number): number {
  const { width: w, height: h } = a;
  let win = Math.min(7, w, h);
  if (win % 2 === 0) win -= 1;
  if (win < 1) return 1;
  // Summed-area tables of x, y, x*x, y*y, x*y (Float64, so exact for 8-bit data up to 2^53).
  const stride = w + 1;
  const table = () => new Float64Array(stride * (h + 1));
  const sx = table();
  const sy = table();
  const sxx = table();
  const syy = table();
  const sxy = table();
  for (let y = 0; y < h; y++) {
    let rx = 0;
    let ry = 0;
    let rxx = 0;
    let ryy = 0;
    let rxy = 0;
    for (let x = 0; x < w; x++) {
      const px = a.data[(y * w + x) * 4 + channel]!;
      const py = b.data[(y * w + x) * 4 + channel]!;
      rx += px;
      ry += py;
      rxx += px * px;
      ryy += py * py;
      rxy += px * py;
      const i = (y + 1) * stride + x + 1;
      const up = i - stride;
      sx[i] = sx[up]! + rx;
      sy[i] = sy[up]! + ry;
      sxx[i] = sxx[up]! + rxx;
      syy[i] = syy[up]! + ryy;
      sxy[i] = sxy[up]! + rxy;
    }
  }
  const area = (t: Float64Array, x: number, y: number) =>
    t[(y + win) * stride + x + win]! -
    t[y * stride + x + win]! -
    t[(y + win) * stride + x]! +
    t[y * stride + x]!;
  const np = win * win;
  const covNorm = np > 1 ? np / (np - 1) : 1;
  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;
  let total = 0;
  let count = 0;
  for (let y = 0; y + win <= h; y++) {
    for (let x = 0; x + win <= w; x++) {
      const ux = area(sx, x, y) / np;
      const uy = area(sy, x, y) / np;
      const vx = covNorm * (area(sxx, x, y) / np - ux * ux);
      const vy = covNorm * (area(syy, x, y) / np - uy * uy);
      const vxy = covNorm * (area(sxy, x, y) / np - ux * uy);
      total += ((2 * ux * uy + c1) * (2 * vxy + c2)) / ((ux * ux + uy * uy + c1) * (vx + vy + c2));
      count++;
    }
  }
  return total / count;
}

/** |a - b| per channel, scaled by `gain` (8 by default) and capped, as an opaque image. */
export function diffRaster(a: Raster, b: Raster, gain = 8): Raster {
  const w = Math.max(a.width, b.width);
  const h = Math.max(a.height, b.height);
  const data = new Uint8Array(w * h * 4);
  const read = (r: Raster, x: number, y: number, c: number) =>
    x < r.width && y < r.height ? r.data[(y * r.width + x) * 4 + c]! : 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const out = (y * w + x) * 4;
      const outside = x >= a.width || x >= b.width || y >= a.height || y >= b.height;
      for (let c = 0; c < 3; c++) {
        data[out + c] = outside
          ? 255
          : Math.min(255, Math.abs(read(a, x, y, c) - read(b, x, y, c)) * gain);
      }
      data[out + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}
