// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Strips: the memory rule for steps libvips does not have (memory at 50 MP). A step works one
// band of rows at a time, in place, with `overlap` rows of context above and below, so its float buffers are a few
// strips, never the image.
import type { Raster } from './types.js';
import { bytes } from './raster.js';

export interface Strip {
  /** The first and one-past-last rows this strip owns (what `fn` may write). */
  y0: number;
  y1: number;
  /** The rows of context actually available around it (`ctx0 <= y0`, `ctx1 >= y1`). */
  ctx0: number;
  ctx1: number;
  /** The samples of rows `ctx0` to `ctx1` (a view, no copy): `(y - ctx0) * stride + x * channels + c`. */
  data: Uint8Array;
  stride: number;
}

/** Call `fn` for each band of at most `rows` rows. The raster is edited in place through `strip.data`. */
export async function forEachStrip(
  raster: Raster,
  rows: number,
  overlap: number,
  fn: (strip: Strip) => void | Promise<void>,
): Promise<void> {
  const data = bytes(raster);
  const stride = raster.width * raster.channels;
  const step = Math.max(1, Math.floor(rows));
  for (let y0 = 0; y0 < raster.height; y0 += step) {
    const y1 = Math.min(raster.height, y0 + step);
    const ctx0 = Math.max(0, y0 - overlap);
    const ctx1 = Math.min(raster.height, y1 + overlap);
    await fn({ y0, y1, ctx0, ctx1, data: data.subarray(ctx0 * stride, ctx1 * stride), stride });
  }
}

/** Rows per strip for a working budget of `budgetBytes` at `bytesPerPixel` (at least 16 rows). */
export function rowsFor(
  width: number,
  bytesPerPixel: number,
  budgetBytes = 64 * 1024 * 1024,
): number {
  return Math.max(16, Math.floor(budgetBytes / (Math.max(1, width) * bytesPerPixel)));
}
