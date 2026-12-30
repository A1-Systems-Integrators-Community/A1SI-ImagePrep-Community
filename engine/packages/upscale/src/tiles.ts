// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (c) 2021, Xintao Wang
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The grid follows Real-ESRGAN: realesrgan/utils.py (`tile_process`, which it says is modified from
// https://github.com/ata4/esrgan-launcher, Apache-2.0). The notices are in engine/notices/texts/realesrgan.
//
// The model's tiling: 128 px tiles in rows, each read with 10 px of
// its neighbors, run through the x4 network, and only its own part kept, so memory is one tile's tensors plus the
// 8-bit output canvas. The arithmetic: the input is `float32(value) / 255`, the output
// `round_half_even(float32(clamp(y, 0, 1)) * 255)`, so a value equal to the reference network's gives the same byte.

export const TILE = 128;
export const TILE_PAD = 10;
/** The most of a side the network sees at once. */
const WINDOW = TILE + 2 * TILE_PAD;
/** The network upscales by 4; a 2x or 3x request resizes its output down. */
export const MODEL_SCALE = 4;

export interface Tile {
  /** The tile's own rectangle in the input, [x0, x1) x [y0, y1). */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** The padded rectangle the network sees. */
  px0: number;
  py0: number;
  px1: number;
  py1: number;
}

/** `ceil(w / 128) * ceil(h / 128)`: the estimate's count. */
export function tileCount(width: number, height: number): number {
  return Math.ceil(width / TILE) * Math.ceil(height / TILE);
}

/** What the network sees of one side for the tile's part [from, to). `oneSize`: a window of one size for every tile, moved
 *  inward at the picture's edges, where the reference shows a smaller one. */
function seen(from: number, to: number, side: number, oneSize: boolean): [number, number] {
  if (!oneSize) return [Math.max(from - TILE_PAD, 0), Math.min(to + TILE_PAD, side)];
  const size = Math.min(WINDOW, side);
  const start = Math.min(Math.max(from - TILE_PAD, 0), side - size);
  return [start, start + size];
}

/** The tiles of a `width` x `height` input, row by row. */
export function tileGrid(width: number, height: number, oneSize = false): Tile[] {
  const tiles: Tile[] = [];
  for (let y0 = 0; y0 < height; y0 += TILE) {
    for (let x0 = 0; x0 < width; x0 += TILE) {
      const y1 = Math.min(y0 + TILE, height);
      const x1 = Math.min(x0 + TILE, width);
      const [px0, px1] = seen(x0, x1, width, oneSize);
      const [py0, py1] = seen(y0, y1, height, oneSize);
      tiles.push({ x0, y0, x1, y1, px0, py0, px1, py1 });
    }
  }
  return tiles;
}

/** `float32(i) / 255` in float32 for every byte (a correctly rounded float32 quotient). */
const TO_FLOAT = Float32Array.from({ length: 256 }, (_, i) => i / 255);

/** The padded tile of an interleaved RGB or RGBA input (alpha ignored) as a 1x3xHxW float32 tensor. */
export function tileTensor(
  src: Uint8Array,
  width: number,
  channels: 3 | 4,
  tile: Tile,
): { data: Float32Array; height: number; width: number } {
  const th = tile.py1 - tile.py0;
  const tw = tile.px1 - tile.px0;
  const plane = th * tw;
  const data = new Float32Array(3 * plane);
  for (let y = 0; y < th; y++) {
    let s = ((tile.py0 + y) * width + tile.px0) * channels;
    const row = y * tw;
    for (let x = 0; x < tw; x++, s += channels) {
      data[row + x] = TO_FLOAT[src[s]!]!;
      data[plane + row + x] = TO_FLOAT[src[s + 1]!]!;
      data[2 * plane + row + x] = TO_FLOAT[src[s + 2]!]!;
    }
  }
  return { data, height: th, width: tw };
}

/** `(float32(clamp(v, 0, 1)) * 255)`, rounded, as a byte (half to even; NaN is 0). */
export function toByte(v: number): number {
  if (!(v > 0)) return 0; // also NaN
  if (v >= 1) return 255;
  const x = Math.fround(Math.fround(v) * 255);
  let r = Math.round(x);
  if (r - x === 0.5 && r % 2 === 1) r -= 1;
  return r;
}

/**
 * Write the network's output for `tile` (1x3x(4h)x(4w) float32) into the RGB canvas of the x4 image, keeping only the
 * tile's own part.
 */
export function placeTile(
  out: Uint8Array,
  outWidth: number,
  result: Float32Array,
  tile: Tile,
): void {
  const s = MODEL_SCALE;
  const rw = (tile.px1 - tile.px0) * s;
  const rh = (tile.py1 - tile.py0) * s;
  const plane = rw * rh;
  if (result.length !== 3 * plane) {
    throw new Error(`the model returned ${result.length} values for a ${rw}x${rh} tile`);
  }
  const oy = (tile.y0 - tile.py0) * s;
  const ox = (tile.x0 - tile.px0) * s;
  const h = (tile.y1 - tile.y0) * s;
  const w = (tile.x1 - tile.x0) * s;
  for (let y = 0; y < h; y++) {
    let d = ((tile.y0 * s + y) * outWidth + tile.x0 * s) * 3;
    const r = (oy + y) * rw + ox;
    for (let x = 0; x < w; x++, d += 3) {
      out[d] = toByte(result[r + x]!);
      out[d + 1] = toByte(result[plane + r + x]!);
      out[d + 2] = toByte(result[2 * plane + r + x]!);
    }
  }
}

/** Runs the network on one 1x3xHxW tensor and returns its 1x3x(4H)x(4W) output. */
export type TileRunner = (
  data: Float32Array,
  height: number,
  width: number,
) => Promise<Float32Array>;

export interface TileOptions {
  /** Before each tile and once at the end, `(done, total)`. */
  onTile?: (done: number, total: number) => void;
  /** Checked before each tile: an aborted signal stops the run with its reason. */
  signal?: AbortSignal;
  /** Monotonic milliseconds (tests drive it). */
  now?: () => number;
  /** Every tile is shown to the network at one size (`needsOneSize`, session.ts). */
  oneSize?: boolean;
}

export interface TileResult {
  /** The x4 image, RGB. */
  rgb: Uint8Array;
  tiles: number;
  /**
   * Seconds of the middle one of the tiles after the first (which includes the warm-up); null with one tile. By the clock, not
   * by the time awake: a run holds its thread, which that clock takes for a sleep. A real sleep falls into one tile.
   */
  secondsPerTile: number | null;
}

/** The x4 RGB image of an RGB or RGBA input (its alpha is not the network's: the caller resamples it). */
export async function upscaleTiles(
  src: Uint8Array,
  width: number,
  height: number,
  channels: 3 | 4,
  run: TileRunner,
  options: TileOptions = {},
): Promise<TileResult> {
  const now = options.now ?? (() => performance.now());
  const outWidth = width * MODEL_SCALE;
  const rgb = new Uint8Array(outWidth * height * MODEL_SCALE * 3);
  const tiles = tileGrid(width, height, options.oneSize);
  const took: number[] = [];
  for (let done = 0; done < tiles.length; done++) {
    options.onTile?.(done, tiles.length);
    options.signal?.throwIfAborted();
    const began = now();
    const tile = tiles[done]!;
    const t = tileTensor(src, width, channels, tile);
    placeTile(rgb, outWidth, await run(t.data, t.height, t.width), tile);
    if (done > 0) took.push(now() - began);
  }
  options.signal?.throwIfAborted();
  options.onTile?.(tiles.length, tiles.length);
  const middle = took.sort((a, b) => a - b)[took.length >> 1];
  const secondsPerTile = middle === undefined ? null : round3(middle / 1000);
  return { rgb, tiles: tiles.length, secondsPerTile };
}

/** Three decimals for the non-negative seconds this records (ties are not a concern at this precision). */
function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
