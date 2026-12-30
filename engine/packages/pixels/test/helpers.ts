// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Shared test helpers: fixtures, small rasters, a pipeline context.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import {
  createRng,
  externalStep,
  makeRaster,
  registerStep,
  unregisterStep,
  type OutputEdit,
  type PipelineContext,
  type PipelinePlan,
  type PipelineStep,
  type Raster,
} from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const fixtureDir = path.resolve(here, '../../../conformance/fixtures/pixels');

export const fixture = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(path.join(fixtureDir, name)));

/** A raster whose pixel (x, y) is (x * 5, y * 7, x + y) mod 256, with alpha (x * 3) when `channels` is 4. */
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

/** `length` bytes of 1 to 254 from a fixed linear congruential stream: noise that is the same on every run. */
export function createSeededBytes(length: number): Uint8Array {
  const data = new Uint8Array(length);
  let state = 4;
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    data[i] = 1 + ((state >>> 24) % 254);
  }
  return data;
}

export function solid(
  width: number,
  height: number,
  rgb: readonly number[],
  alpha?: number,
): Raster {
  const channels = alpha === undefined ? 3 : 4;
  const r = makeRaster(width, height, channels);
  const d = r.data as Uint8Array;
  for (let i = 0; i < width * height; i++) {
    d[i * channels] = rgb[0]!;
    d[i * channels + 1] = rgb[1]!;
    d[i * channels + 2] = rgb[2]!;
    if (alpha !== undefined) d[i * channels + 3] = alpha;
  }
  return r;
}

export function context(over: Partial<PipelineContext> = {}): PipelineContext {
  return {
    seedKey: 'seed',
    organizationId: 'org-1',
    sourceUpright: true,
    rng: createRng('seed'),
    signal: new AbortController().signal,
    log: () => {},
    ...over,
  };
}

export async function encodePng(r: Raster): Promise<Uint8Array> {
  const b = await sharp(Buffer.from(r.data as Uint8Array), {
    raw: { width: r.width, height: r.height, channels: r.channels },
  })
    .png()
    .toBuffer();
  return new Uint8Array(b);
}

export const sample = (r: Raster, x: number, y: number): number[] =>
  Array.from(
    (r.data as Uint8Array).subarray(
      (y * r.width + x) * r.channels,
      (y * r.width + x + 1) * r.channels,
    ),
  );

// ---- a made-up module: stamps ---------------------------------------------------------------------------------------

/** What the stamp steps do to an image; a test replaces what it needs. */
export interface StampBodies {
  /** The bytes `stamp_jpeg` hands back. */
  jpeg?: Uint8Array;
  /** What `stamp_note` does to the encoded output. */
  note?: NonNullable<PipelineContext['outputEdit']>;
}

/** Appends `length` zero bytes. */
export const append =
  (length: number): OutputEdit =>
  (encoded) =>
    Uint8Array.from([...encoded, ...new Uint8Array(length)]);

/** `stamp` keeps the alpha itself, `stamp_tone` does not; `stamp_jpeg` hands back JPEG bytes, `stamp_note` an edit. */
export const stampPlan: PipelinePlan = {
  steps: (options) =>
    ['stamp', 'stamp_tone', 'stamp_note', 'stamp_jpeg']
      .filter((name) => Boolean(options[name]))
      .map((name): PipelineStep => ({
        ...externalStep(name, 'stamps', { ink: options['stamp_ink'] ?? 'blue' }),
        keepsAlpha: name !== 'stamp_tone',
      })),
  bytesPerPixel: (options) => (options['stamp'] ? 24 : 0),
};

/** Registers the stamp steps' bodies; the result takes them away again. */
export function registerStamps(bodies: StampBodies = {}): () => void {
  registerStep('stamp', async (raster) => raster);
  registerStep('stamp_tone', async (raster) => raster);
  registerStep('stamp_note', async (raster, ctx) => {
    ctx.outputEdit = bodies.note ?? (async () => append(9));
    return raster;
  });
  registerStep('stamp_jpeg', async (raster, ctx) => {
    if (bodies.jpeg) ctx.encodedJpeg = { bytes: bodies.jpeg, params: { stamped: true } };
    return raster;
  });
  return () => {
    for (const name of ['stamp', 'stamp_tone', 'stamp_note', 'stamp_jpeg']) unregisterStep(name);
  };
}
