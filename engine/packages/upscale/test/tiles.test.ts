// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The tiling (`_upscale_model`'s loop): exact stitching, the tile callback, cancel between tiles, the measured speed.
import { describe, expect, it } from 'vitest';
import {
  MODEL_SCALE,
  TILE,
  placeTile,
  tileCount,
  tileGrid,
  tileTensor,
  toByte,
  upscaleTiles,
} from '../src/tiles.js';
import { nearestX4, noise } from './helpers.js';

/** Nearest x4 of an interleaved image, RGB out. */
function nearest(src: Uint8Array, w: number, h: number, channels: 3 | 4): Uint8Array {
  const out = new Uint8Array(w * 4 * h * 4 * 3);
  for (let y = 0; y < h * 4; y++) {
    for (let x = 0; x < w * 4; x++) {
      const s = ((y >> 2) * w + (x >> 2)) * channels;
      out.set(src.subarray(s, s + 3), (y * w * 4 + x) * 3);
    }
  }
  return out;
}

describe('tiles', () => {
  it('counts tiles as the estimate does', () => {
    expect(tileCount(1, 1)).toBe(1);
    expect(tileCount(129, 128)).toBe(2);
    expect(tileCount(1024, 1024)).toBe(64);
    expect(TILE).toBe(128);
    expect(MODEL_SCALE).toBe(4);
  });

  it('pads each tile by 10 px inside the image, row by row', () => {
    const grid = tileGrid(300, 200);
    expect(grid).toHaveLength(6);
    expect(grid[0]).toEqual({ x0: 0, y0: 0, x1: 128, y1: 128, px0: 0, py0: 0, px1: 138, py1: 138 });
    expect(grid[1]).toMatchObject({ x0: 128, px0: 118, px1: 266 });
    expect(grid[5]).toEqual({
      x0: 256,
      y0: 128,
      x1: 300,
      y1: 200,
      px0: 246,
      py0: 118,
      px1: 300,
      py1: 200,
    });
  });

  it('stitches the tiles into exactly the whole-image x4', async () => {
    for (const channels of [3, 4] as const) {
      const src = noise(300, 200, channels);
      const out = await upscaleTiles(src, 300, 200, channels, nearestX4);
      expect(Buffer.from(out.rgb).equals(Buffer.from(nearest(src, 300, 200, channels)))).toBe(true);
    }
  });

  it('shows every tile at one size when asked, moved inwards at the edges, and gives the same picture', async () => {
    // 257 x 130: the reference's grid ends in tiles 11 and 12 px narrow
    for (const [width, height, size] of [
      [257, 130, '148x130'],
      [300, 200, '148x148'],
      [90, 129, '90x129'],
      [1, 1, '1x1'],
    ] as const) {
      const grid = tileGrid(width, height, true);
      const plain = tileGrid(width, height);
      expect(new Set(grid.map((t) => `${t.px1 - t.px0}x${t.py1 - t.py0}`))).toEqual(
        new Set([size]),
      );
      grid.forEach((t, i) => {
        const p = plain[i]!;
        // the tile's own part is the same, and it sees all that it saw, inside the picture
        expect([t.x0, t.y0, t.x1, t.y1]).toEqual([p.x0, p.y0, p.x1, p.y1]);
        expect(t.px0 >= 0 && t.py0 >= 0 && t.px1 <= width && t.py1 <= height).toBe(true);
        expect(t.px0 <= p.px0 && t.py0 <= p.py0 && t.px1 >= p.px1 && t.py1 >= p.py1).toBe(true);
      });
      const src = noise(width, height, 3);
      const out = await upscaleTiles(src, width, height, 3, nearestX4, { oneSize: true });
      expect(Buffer.from(out.rgb).equals(Buffer.from(nearest(src, width, height, 3)))).toBe(true);
    }
  });

  it('turns bytes into float32 and back, rounding half to even', () => {
    const t = tileTensor(Uint8Array.of(0, 51, 255), 1, 3, tileGrid(1, 1)[0]!);
    expect([...t.data]).toEqual([0, Math.fround(51 / 255), 1]);
    expect([toByte(0), toByte(-0.2), toByte(Number.NaN), toByte(1), toByte(7)]).toEqual([
      0, 0, 0, 255, 255,
    ]);
    expect(toByte(0.5)).toBe(128); // 127.5 is a tie: half to even
    for (let i = 0; i < 256; i++) expect(toByte(Math.fround(i / 255))).toBe(i);
  });

  it('refuses a tile result of the wrong size', () => {
    const tile = tileGrid(4, 4)[0]!;
    expect(() => placeTile(new Uint8Array(16 * 16 * 3), 16, new Float32Array(5), tile)).toThrow(
      /returned 5/,
    );
  });

  it('reports every tile, then the total', async () => {
    const seen: Array<[number, number]> = [];
    await upscaleTiles(noise(300, 200, 3), 300, 200, 3, nearestX4, {
      onTile: (d, t) => seen.push([d, t]),
    });
    expect(seen.map(([d]) => d)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(new Set(seen.map(([, t]) => t))).toEqual(new Set([6]));
  });

  it('stops between tiles on a cancel, before the next tile runs', async () => {
    const controller = new AbortController();
    let runs = 0;
    const counting = async (d: Float32Array, h: number, w: number) => {
      runs++;
      return nearestX4(d, h, w);
    };
    await expect(
      upscaleTiles(noise(300, 300, 3), 300, 300, 3, counting, {
        signal: controller.signal,
        onTile: (done) => {
          if (done === 2) controller.abort();
        },
      }),
    ).rejects.toThrow();
    expect(runs).toBe(2);
  });

  it('measures the seconds a tile from the second tile on, none for one tile', async () => {
    let t = 0;
    let runs = 0;
    const slow = async (d: Float32Array, h: number, w: number) => {
      runs += 1;
      // The warm-up, then a tile the computer slept an hour in
      t += runs === 1 ? 9_000 : runs === 4 ? 3_600_250 : 250;
      return nearestX4(d, h, w);
    };
    const many = await upscaleTiles(noise(300, 200, 3), 300, 200, 3, slow, { now: () => t });
    expect(many.tiles).toBe(6);
    expect(many.secondsPerTile).toBe(0.25);
    const one = await upscaleTiles(noise(40, 30, 3), 40, 30, 3, nearestX4);
    expect([one.tiles, one.secondsPerTile]).toEqual([1, null]);
  });
});
