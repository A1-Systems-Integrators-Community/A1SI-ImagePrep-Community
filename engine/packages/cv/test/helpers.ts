// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Shared test helpers: the kit's reference outputs and the cv fixtures.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeImage } from '@imageprep/testkit';
import { createRng, makeRaster, type PipelineContext, type Raster } from '@imageprep/pixels';

const here = path.dirname(fileURLToPath(import.meta.url));
export const conformance = path.resolve(here, '../../../conformance');
export const kitDir = path.join(conformance, 'cv', 'kit');

export const kit = JSON.parse(
  readFileSync(path.join(conformance, 'cv', 'kit.json'), 'utf8'),
) as Record<string, unknown>;

/** A kit PNG as interleaved samples: grey PNGs as one channel, colour as three (the kit's decoder gives RGBA). */
export function kitImage(name: string): {
  width: number;
  height: number;
  channels: number;
  data: Uint8Array;
} {
  const bytes = new Uint8Array(readFileSync(path.join(kitDir, name)));
  const img = decodeImage(bytes);
  const grey = bytes[25] === 0; // the IHDR colour type
  const cn = grey ? 1 : 3;
  const n = img.width * img.height;
  const data = new Uint8Array(n * cn);
  for (let i = 0; i < n; i++) for (let c = 0; c < cn; c++) data[i * cn + c] = img.data[i * 4 + c]!;
  return { width: img.width, height: img.height, channels: cn, data };
}

export const fixtureBytes = (rel: string): Uint8Array =>
  new Uint8Array(readFileSync(path.join(conformance, 'fixtures', rel)));

/** Swap channels 0 and 2 of interleaved 3-channel data (BGR <-> RGB). */
export function swapRB(data: Uint8Array): Uint8Array {
  const out = Uint8Array.from(data);
  for (let i = 0; i < out.length; i += 3) {
    out[i] = data[i + 2]!;
    out[i + 2] = data[i]!;
  }
  return out;
}

/** How many samples differ, and by at most how much. */
export function diff(a: ArrayLike<number>, b: ArrayLike<number>): { count: number; max: number } {
  let count = 0;
  let max = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i]! - b[i]!);
    if (d) {
      count++;
      if (d > max) max = d;
    }
  }
  return { count, max };
}

export function rgb(width: number, height: number, data: Uint8Array, channels: 3 | 4 = 3): Raster {
  return makeRaster(width, height, channels, 'srgb', data);
}

/** A raster whose pixel (x, y) is (x * 5, y * 7, x + y) mod 256. */
export function pattern(width: number, height: number, channels: 3 | 4 = 3): Raster {
  const data = new Uint8Array(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * channels;
      data[i] = (x * 5) % 256;
      data[i + 1] = (y * 7) % 256;
      data[i + 2] = (x + y) % 256;
      if (channels === 4) data[i + 3] = (x * 3 + 40) % 256;
    }
  }
  return makeRaster(width, height, channels, 'srgb', data);
}

export function context(overrides: Partial<PipelineContext> = {}): PipelineContext {
  return {
    seedKey: 'x',
    organizationId: 'org-1',
    sourceUpright: true,
    rng: createRng('x'),
    signal: new AbortController().signal,
    log: () => {},
    ...overrides,
  };
}
