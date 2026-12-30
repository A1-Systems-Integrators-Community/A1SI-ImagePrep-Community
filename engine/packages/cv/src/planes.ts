// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Plane helpers: one channel of an interleaved 8-bit raster at a time (the memory rule: no full-size float64 buffer,
// one channel's planes at most), the OpenCV grey conversion, and the raster checks every step makes.
import { StepError, type Raster } from '@imageprep/pixels';
import { grayCv } from '@imageprep/scoring';

/** The 8-bit samples of an RGB or RGBA raster. */
export function samples(r: Raster): Uint8Array {
  if (!(r.data instanceof Uint8Array) || r.depth !== 8 || (r.channels !== 3 && r.channels !== 4))
    throw new StepError('a cv step works on 8-bit RGB or RGBA');
  return r.data;
}

/** An 8-bit RGB raster's samples: colour-only steps get RGB (the pipeline sets the alpha aside first). */
export function rgbSamples(r: Raster): Uint8Array {
  const data = samples(r);
  if (r.channels !== 3)
    throw new StepError('a colour-only step works on RGB: the pipeline sets the alpha aside');
  return data;
}

/** The same raster with new samples (and size). */
export function withSamples(
  r: Raster,
  data: Uint8Array,
  width = r.width,
  height = r.height,
  channels: 3 | 4 = r.channels === 4 ? 4 : 3,
): Raster {
  return { ...r, width, height, channels, depth: 8, data };
}

/** Channel `c` of an interleaved image as its own plane. */
export function getPlane(
  data: Uint8Array,
  n: number,
  channels: number,
  c: number,
  out = new Uint8Array(n),
): Uint8Array {
  for (let i = 0, j = c; i < n; i++, j += channels) out[i] = data[j]!;
  return out;
}

/** Write a plane back into channel `c` of an interleaved image. */
export function setPlane(
  data: Uint8Array,
  plane: ArrayLike<number>,
  channels: number,
  c: number,
): void {
  const n = plane.length;
  for (let i = 0, j = c; i < n; i++, j += channels) data[j] = plane[i]!;
}

/** OpenCV's `cvtColor(rgb, COLOR_RGB2GRAY)` (the same fixed point as BGR2GRAY with the channels named right). */
export function grayPlane(data: Uint8Array, n: number, channels: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += channels)
    out[i] = grayCv(data[j]!, data[j + 1]!, data[j + 2]!);
  return out;
}

/** OpenCV's `saturate_cast<uchar>` of a rounded value (round half to even, then clamp). */
export function sat8(v: number): number {
  if (!(v > 0)) return 0;
  if (v >= 255) return 255;
  const f = Math.floor(v);
  const d = v - f;
  return d > 0.5 || (d === 0.5 && (f & 1) === 1) ? f + 1 : f;
}

/** Clip to 0 to 255, then truncate toward zero. */
export const trunc8 = (v: number): number => (v <= 0 ? 0 : v >= 255 ? 255 : Math.trunc(v));

/**
 * A job's `strength` as the steps use it: 0 to 100 (accepted.json A-C06): a hostile value
 * (1e9) makes a kernel of 6e9 taps; the job validator bounds it too.
 */
export function strengthOf(value: number): number {
  return value < 0 ? 0 : value > 100 ? 100 : value;
}

/**
 * The abort check a step makes at its entry. The loops are synchronous: a cancel is a message the event loop never
 * reads while one runs, so a check inside a loop could not fire; the host's kill ends a cancelled worker.
 */
export function checkSignal(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new StepError('The job was cancelled.');
}
