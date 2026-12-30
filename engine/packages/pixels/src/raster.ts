// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Raster helpers: 8-bit RGB or RGBA, and the sharp bridge. Sharp runs with `cache(false)` and a bounded concurrency
// (`configureSharp`), so a worker's libvips keeps no operation cache and no more threads than the worker may use.
import sharp, { type Sharp } from 'sharp';
import type { ColourSpace, Raster } from './types.js';
import { StepError } from './types.js';

let configured = false;

/** Once per process (the pixel functions call it): no operation cache, `concurrency` libvips threads. */
export function configureSharp(concurrency = 2): void {
  if (configured) return;
  configured = true;
  // Allow-list of decoders: the five formats the app opens, from a buffer. SVG, PDF, GIF, ICO, JPEG-XL, OpenSlide,
  // ImageMagick and the rest stay blocked (a PNG-magic file whose body is an SVG or a polyglot cannot reach them).
  sharp.block({ operation: ['VipsForeignLoad'] });
  sharp.unblock({
    operation: [
      'VipsForeignLoadJpegBuffer',
      'VipsForeignLoadPngBuffer',
      'VipsForeignLoadWebpBuffer',
      'VipsForeignLoadHeifBuffer',
      'VipsForeignLoadTiffBuffer',
    ],
  });
  sharp.cache(false);
  sharp.concurrency(concurrency);
}

export function makeRaster(
  width: number,
  height: number,
  channels: 3 | 4,
  colourSpace: ColourSpace = 'srgb',
  data?: Uint8Array,
): Raster {
  return {
    width,
    height,
    channels,
    depth: 8,
    data: data ?? new Uint8Array(width * height * channels),
    colourSpace,
    icc: null,
  };
}

/** The 8-bit samples of a raster (the pipeline never holds 16-bit or float rasters). */
export function bytes(r: Raster): Uint8Array {
  if (!(r.data instanceof Uint8Array) || r.depth !== 8)
    throw new StepError('the pipeline needs an 8-bit raster');
  return r.data;
}

export function withData(
  r: Raster,
  width: number,
  height: number,
  channels: 3 | 4,
  data: Uint8Array,
): Raster {
  return { ...r, width, height, channels, depth: 8, data };
}

/** The colour channels and the alpha plane (null for RGB). */
export function splitAlpha(r: Raster): { rgb: Raster; alpha: Uint8Array | null } {
  if (r.channels !== 4) return { rgb: r, alpha: null };
  const src = bytes(r);
  const n = r.width * r.height;
  const rgb = new Uint8Array(n * 3);
  const alpha = new Uint8Array(n);
  for (let i = 0, j = 0, k = 0; i < n; i++, j += 4, k += 3) {
    rgb[k] = src[j]!;
    rgb[k + 1] = src[j + 1]!;
    rgb[k + 2] = src[j + 2]!;
    alpha[i] = src[j + 3]!;
  }
  return { rgb: withData(r, r.width, r.height, 3, rgb), alpha };
}

export function joinAlpha(rgb: Raster, alpha: Uint8Array | null): Raster {
  if (!alpha) return rgb;
  const src = bytes(rgb);
  const n = rgb.width * rgb.height;
  const out = new Uint8Array(n * 4);
  for (let i = 0, j = 0, k = 0; i < n; i++, j += 4, k += 3) {
    out[j] = src[k]!;
    out[j + 1] = src[k + 1]!;
    out[j + 2] = src[k + 2]!;
    out[j + 3] = alpha[i]!;
  }
  return withData(rgb, rgb.width, rgb.height, 4, out);
}

/** The raster's channel count as the 3 or 4 the pipeline holds. */
export const chans = (r: Raster): 3 | 4 => (r.channels === 4 ? 4 : 3);

/** A sharp pipeline over a raster's samples (no copy: sharp reads the typed array's buffer). */
export function sharpOf(r: Raster): Sharp {
  configureSharp();
  const d = bytes(r);
  return sharp(Buffer.from(d.buffer, d.byteOffset, d.byteLength), {
    raw: { width: r.width, height: r.height, channels: r.channels },
    limitInputPixels: false,
  });
}

/** Run a sharp pipeline to an 8-bit raster with `channels` channels, in `like`'s colour space (no ICC). */
export async function rasterOf(
  pipeline: Sharp,
  channels: 3 | 4,
  like: { colourSpace: ColourSpace },
): Promise<Raster> {
  const p = channels === 4 ? pipeline.ensureAlpha() : pipeline.removeAlpha();
  const { data, info } = await p.raw().toBuffer({ resolveWithObject: true });
  if (info.channels !== channels)
    throw new StepError(`expected ${channels} channels, got ${info.channels}`);
  return {
    width: info.width,
    height: info.height,
    channels,
    depth: 8,
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    colourSpace: like.colourSpace,
    icc: null,
  };
}

/** `x / 255` for a product of two bytes, rounded half up in integers. */
export function div255(v: number): number {
  const t = v + 128;
  return ((t >> 8) + t) >> 8;
}

export function clamp8(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}
