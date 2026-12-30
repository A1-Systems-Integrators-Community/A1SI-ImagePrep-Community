// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Film grain, red-eye, the watermark, thumbnails, strips, the seeded random source and the registry.
import { afterEach, describe, expect, it } from 'vitest';
import {
  FONT_SHA256,
  THUMBNAIL_SIZES,
  fontPath,
  setFontPath,
  createRng,
  filmGrain,
  forEachStrip,
  registerEyeDetector,
  removeRedEye,
  rowsFor,
  stableHash32,
  textWatermark,
  thumbnailSize,
  thumbnailsFromFile,
  thumbnailsFromRaster,
  type Raster,
} from '../src/index.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { fixture, pattern, sample, solid } from './helpers.js';

afterEach(() => registerEyeDetector(null));

describe('the seeded random source', () => {
  it('hashes with stable_hash32 (the first four bytes of the SHA-256)', () => {
    expect(stableHash32('abc')).toBe(0xba7816bf);
  });

  it('gives the same stream for the same key in any process, and another for another key', () => {
    const a = createRng('image-1');
    const b = createRng('image-1');
    const c = createRng('image-2');
    const draw = (r: ReturnType<typeof createRng>) => Array.from({ length: 6 }, () => r.next());
    expect(draw(a)).toEqual(draw(b));
    expect(draw(createRng('image-1'))).not.toEqual(draw(c));
    // pinned: the baseline changes only on purpose
    expect(createRng('abc').next()).toBeCloseTo(0.8299602686, 8);
  });

  it('draws normals with the right mean and spread, and integers in range', () => {
    const r = createRng('stats');
    const xs = Array.from({ length: 20000 }, () => r.normal(10));
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
    expect(Math.abs(mean)).toBeLessThan(0.3);
    expect(sd).toBeGreaterThan(9.7);
    expect(sd).toBeLessThan(10.3);
    const ints = Array.from({ length: 500 }, () => r.int(3, 6));
    expect(Math.min(...ints)).toBe(3);
    expect(Math.max(...ints)).toBe(6);
  });
});

describe('strips', () => {
  it('visit every row once, with the context rows around them, editing in place', async () => {
    const r = pattern(7, 20);
    const seen: Array<[number, number, number, number]> = [];
    await forEachStrip(r, 8, 2, (s) => {
      seen.push([s.y0, s.y1, s.ctx0, s.ctx1]);
      expect(s.data.length).toBe((s.ctx1 - s.ctx0) * s.stride);
      s.data[(s.y0 - s.ctx0) * s.stride] = 77;
    });
    expect(seen).toEqual([
      [0, 8, 0, 10],
      [8, 16, 6, 18],
      [16, 20, 14, 20],
    ]);
    expect(sample(r, 0, 8)[0]).toBe(77);
    expect(rowsFor(1000, 8)).toBe(8388);
    expect(rowsFor(100000, 1000)).toBe(16);
  });
});

describe('film grain', () => {
  it('adds seeded noise, the same for the same seed, and keeps the alpha', async () => {
    const r = solid(40, 30, [128, 128, 128], 77);
    const a = await filmGrain(r, createRng('g'), 40, 1, true);
    const b = await filmGrain(r, createRng('g'), 40, 1, true);
    expect(Buffer.from(a.data as Uint8Array).equals(Buffer.from(b.data as Uint8Array))).toBe(true);
    const d = a.data as Uint8Array;
    let off = 0;
    for (let i = 0; i < 40 * 30; i++) {
      expect(d[i * 4 + 3]).toBe(77);
      if (d[i * 4] !== 128) off++;
    }
    expect(off).toBeGreaterThan(900);
    expect(
      Buffer.from((await filmGrain(r, createRng('other'), 40, 1, true)).data as Uint8Array).equals(
        Buffer.from(d),
      ),
    ).toBe(false);
  });

  it('draws gray grain once per pixel for black and white film, coarse grain at a lower resolution', async () => {
    const r = solid(24, 24, [100, 100, 100]);
    const bw = (await filmGrain(r, createRng('g'), 50, 1, false)).data as Uint8Array;
    for (let i = 0; i < 24 * 24; i++) expect(bw[i * 3]).toBe(bw[i * 3 + 1]);
    const coarse = (await filmGrain(r, createRng('g'), 50, 3, true)).data as Uint8Array;
    expect(new Set(Array.from(coarse)).size).toBeGreaterThan(5);
    const coarseBw = (await filmGrain(r, createRng('g'), 50, 3, false)).data as Uint8Array;
    expect(coarseBw[0]).toBe(coarseBw[1]);
    const none = (await filmGrain(r, createRng('g'), 0, 1, true)).data as Uint8Array;
    expect(Array.from(none.slice(0, 3))).toEqual([100, 100, 100]);
  });
});

describe('red-eye removal', () => {
  const red = (): Raster => solid(60, 60, [200, 30, 30]);

  it('does nothing without a detector, or when no eye is found', async () => {
    const r = red();
    expect(await removeRedEye(r)).toBe(r);
    registerEyeDetector(async () => []);
    expect(await removeRedEye(r)).toBe(r);
  });

  it('desaturates red-dominant pixels inside each pupil circle only', async () => {
    registerEyeDetector(async () => [
      [10, 10, 30, 30],
      [0, 0, 1, 1],
      [-50, -50, 12, 12],
    ]);
    const out = await removeRedEye(solid(60, 60, [200, 30, 30], 90), 0.6);
    expect(sample(out, 25, 25)).toEqual([30, 30, 30, 90]); // the pupil: red replaced by the green-blue average
    expect(sample(out, 50, 50)).toEqual([200, 30, 30, 90]); // outside any eye: untouched
    expect(sample(out, 11, 25)).toEqual([200, 30, 30, 90]); // inside the box, outside the circle
  });

  it('leaves pixels that are not red dominant', async () => {
    registerEyeDetector(async () => [[10, 10, 30, 30]]);
    const grey = solid(60, 60, [100, 100, 100]);
    expect(sample(await removeRedEye(grey), 25, 25)).toEqual([100, 100, 100]);
  });
});

describe('the text watermark', () => {
  it('writes text at the chosen corner and returns the same kind of raster', async () => {
    const base = solid(200, 100, [0, 0, 0]);
    const out = await textWatermark(base, {
      text: 'Hello',
      position: 'bottom_right',
      colour: [255, 255, 255],
      opacity: 1,
    });
    expect(out.channels).toBe(3);
    const bright = (x0: number, y0: number, x1: number, y1: number) => {
      let n = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) if (sample(out, x, y)[0]! > 100) n++;
      return n;
    };
    expect(bright(100, 50, 200, 100)).toBeGreaterThan(10);
    expect(bright(0, 0, 100, 50)).toBe(0);
    const topLeft = await textWatermark(base, {
      text: 'Hello',
      position: 'top_left',
      colour: [255, 255, 255],
      opacity: 1,
    });
    expect(sample(topLeft, 150, 80)).toEqual([0, 0, 0]);
  });

  it('does nothing for an empty text, draws over transparency at the opacity, and rotates the layer', async () => {
    const base = solid(120, 80, [0, 0, 0], 0);
    expect(await textWatermark(base, { text: '' })).toBe(base);
    const out = await textWatermark(base, {
      text: 'MM',
      position: 'center',
      opacity: 0.5,
      fontSize: 30,
      colour: [255, 0, 0],
    });
    expect(out.channels).toBe(4);
    const alphas = new Set<number>();
    for (let i = 3; i < (out.data as Uint8Array).length; i += 4)
      alphas.add((out.data as Uint8Array)[i]!);
    expect(Math.max(...alphas)).toBeGreaterThan(100);
    expect(Math.max(...alphas)).toBeLessThan(200);
    const turned = await textWatermark(solid(120, 80, [10, 10, 10]), {
      text: 'MM',
      position: 'center',
      rotation: 90,
      fontSize: 30,
      opacity: 1,
    });
    const straight = await textWatermark(solid(120, 80, [10, 10, 10]), {
      text: 'MM',
      position: 'center',
      fontSize: 30,
      opacity: 1,
    });
    expect(
      Buffer.from(turned.data as Uint8Array).equals(Buffer.from(straight.data as Uint8Array)),
    ).toBe(false);
    // text over a half-transparent pixel and an unknown position name (bottom right)
    const half = await textWatermark(solid(120, 80, [50, 50, 50], 128), {
      text: 'MM',
      position: 'nowhere',
      opacity: 0.7,
      fontSize: 40,
    });
    expect(half.channels).toBe(4);
  });
});

describe('thumbnails', () => {
  it('sizes: the box is not exceeded and nothing is enlarged', () => {
    expect(THUMBNAIL_SIZES).toEqual([96, 200, 400]);
    expect(thumbnailSize(800, 450, 400)).toEqual([400, 225]);
    expect(thumbnailSize(450, 800, 96)).toEqual([54, 96]);
    expect(thumbnailSize(300, 100, 400)).toEqual([300, 100]);
    expect(thumbnailSize(1000, 3, 96)).toEqual([96, 1]);
    expect(thumbnailSize(3, 1000, 96)).toEqual([1, 96]);
    expect(thumbnailSize(1000, 1000, 96)).toEqual([96, 96]);
  });

  it('are WebP at three sizes, upright, from a file or from a raster', async () => {
    const sizes = await thumbnailsFromFile(fixture('hazy_landscape.jpg'));
    expect(sizes.map((t) => [t.size, t.width, t.height])).toEqual([
      [96, 96, 54],
      [200, 200, 113],
      [400, 400, 225],
    ]);
    expect((await sharp(Buffer.from(sizes[0]!.bytes)).metadata()).format).toBe('webp');
    // a phone portrait (EXIF 6) comes out upright
    const portrait = await thumbnailsFromFile(fixture('orient_6.jpg'));
    expect([portrait[0]!.width, portrait[0]!.height]).toEqual([60, 96]);
    const small = await thumbnailsFromRaster(pattern(50, 30, 4), [96]);
    expect([small[0]!.width, small[0]!.height]).toEqual([50, 30]);
  });

  it('go through decode for sources libvips cannot turn straight into sRGB', async () => {
    const cmyk = await thumbnailsFromFile(fixture('cmyk_photo.jpg'), [100]);
    expect([cmyk[0]!.width, cmyk[0]!.height]).toEqual([100, 75]);
    const grey16 = await thumbnailsFromFile(fixture('grey16.png'), [64]);
    expect(grey16[0]!.width).toBe(64);
    const grey = await thumbnailsFromFile(fixture('grey.jpg'), [64]);
    expect((await sharp(Buffer.from(grey[0]!.bytes)).metadata()).channels).toBeGreaterThanOrEqual(
      3,
    );
  });
});

describe('the bundled watermark font', () => {
  it('is the pinned file, and a different one is refused', () => {
    expect(createHash('sha256').update(readFileSync(fontPath())).digest('hex')).toBe(FONT_SHA256);
    expect(
      readFileSync(new URL('../assets/DejaVuSans-LICENSE.txt', import.meta.url), 'utf8'),
    ).toContain('Bitstream Vera');
    setFontPath(fileURLToPath(new URL('../assets/DejaVuSans-LICENSE.txt', import.meta.url)));
    expect(() => fontPath()).toThrow('not the pinned DejaVu Sans 2.37');
    setFontPath(fileURLToPath(new URL('../assets/DejaVuSans.ttf', import.meta.url)));
    expect(fontPath()).toContain('DejaVuSans.ttf');
  });
});
