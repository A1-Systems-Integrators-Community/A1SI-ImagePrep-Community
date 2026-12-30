// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The geometry and canvas steps (resize, crop, rotation, orientation, canvas), as properties and exact values.
import { describe, expect, it } from 'vitest';
import {
  addBorder,
  applyExifOrientation,
  aspectRatioPad,
  circleCrop,
  circleMask,
  cropBox,
  cropToAspectRatio,
  flipHorizontal,
  flipVertical,
  kernelFor,
  parseAspectRatio,
  resize,
  rotateArbitrary,
  rotateFixed,
  rotationMatrix,
  transpose,
  upscaleResample,
  validOrientation,
  type Raster,
} from '../src/index.js';
import { pattern, sample, solid } from './helpers.js';

describe('resize', () => {
  const photo = pattern(1000, 500);
  const dims = async (o: Parameters<typeof resize>[1], r: Raster = photo) => {
    const out = await resize(r, o);
    return [out.raster.width, out.raster.height];
  };

  it('fit scales into the box, up or down', async () => {
    expect(await dims({ width: 400, height: 400 })).toEqual([400, 200]);
    expect(await dims({ width: 3000, height: 3000 })).toEqual([3000, 1500]);
  });

  it('meets a side given alone exactly, the other following the aspect ratio', async () => {
    expect(await dims({ width: 1000 }, pattern(1920, 1080))).toEqual([1000, 562]); // the width exactly (it was 999)
    expect(await dims({ height: 300 })).toEqual([600, 300]);
    expect(await dims({ width: 1280 }, pattern(10000, 1))).toEqual([1280, 1]);
    expect(await dims({ width: 1280, mode: 'fill' }, pattern(10000, 1))).toEqual([1280, 1]);
    expect(await dims({ width: 1280, mode: 'exact' }, pattern(10000, 1))).toEqual([1280, 1]);
  });

  it('fit_down never enlarges and says why', async () => {
    const small = await resize(pattern(900, 600), { width: 1920, mode: 'fit_down' });
    expect(small.kept).toEqual([900, 600]);
    expect(small.raster.width).toBe(900);
    const within = await resize(pattern(100, 100), { width: 3000, height: 3000, mode: 'fit_down' });
    expect(within.kept).toEqual([100, 100]);
    const shrunk = await resize(pattern(900, 600), { width: 450, mode: 'fit_down' });
    expect(shrunk.kept).toBeNull();
    expect(shrunk.raster.width).toBe(450);
    expect(
      (await resize(pattern(9000, 1000), { width: 1280, mode: 'fit_down' })).raster.height,
    ).toBe(142);
  });

  it('fill covers the box and crops the centre', async () => {
    const out = await resize(solid(1000, 500, [1, 2, 3]), {
      width: 300,
      height: 300,
      mode: 'fill',
    });
    expect([out.raster.width, out.raster.height]).toEqual([300, 300]);
    expect(sample(out.raster, 150, 150)).toEqual([1, 2, 3]);
  });

  it('exact stretches, percent scales, nothing given changes nothing', async () => {
    expect(await dims({ width: 321, height: 123, mode: 'exact' })).toEqual([321, 123]);
    expect(await dims({ width: 37, mode: 'percent' })).toEqual([370, 185]);
    expect((await resize(photo, {})).raster).toBe(photo);
    expect((await resize(photo, { width: 0, height: 0 })).raster).toBe(photo);
    await expect(resize(photo, { mode: 'percent' })).rejects.toThrow('Percent mode requires');
    await expect(resize(photo, { width: 5, mode: 'sideways' })).rejects.toThrow(
      "Unknown resize mode 'sideways'. Supported: fit, fit_down, fill, exact, percent",
    );
  });

  it('keeps colour and alpha when it resamples, with every kernel', async () => {
    const r = solid(40, 40, [200, 100, 50], 128);
    for (const resampling of ['lanczos', 'bicubic', 'bilinear', 'nearest']) {
      const out = (await resize(r, { width: 17, resampling })).raster;
      expect(out.channels).toBe(4);
      expect(sample(out, 8, 8)[3]).toBe(128);
      expect(Math.abs(sample(out, 8, 8)[0]! - 200)).toBeLessThanOrEqual(1);
    }
    expect(() => kernelFor('area')).toThrow("Unknown resampling method 'area'");
    expect(kernelFor(' Lanczos ')).toBe('lanczos3');
  });

  it('refuses a result past the limits before allocating it, the fill intermediate included', async () => {
    await expect(
      resize(pattern(100, 100), { width: 20000, mode: 'exact', height: 10 }),
    ).rejects.toThrow('Resize to 20000x10 is refused');
    await expect(
      resize(pattern(1, 10000), { width: 320, height: 100, mode: 'fill' }),
    ).rejects.toThrow(/Resize to 320x3200000 is refused/);
    await expect(resize(pattern(100, 100), { width: 9000, mode: 'percent' })).rejects.toThrow(
      /is refused/,
    );
  });
});

describe('crop to an aspect ratio', () => {
  it('keeps the largest centred region', () => {
    expect(cropToAspectRatio(pattern(400, 2000), '16:9')).toMatchObject({
      width: 400,
      height: 225,
    });
    expect(cropToAspectRatio(pattern(1200, 400), '1:1')).toMatchObject({ width: 400, height: 400 });
    const same = pattern(160, 90);
    expect(cropToAspectRatio(same, '16:9')).toBe(same);
    const r = cropToAspectRatio(pattern(300, 100), '1:1');
    expect(sample(r, 0, 0)).toEqual(sample(pattern(300, 100), 100, 0));
  });

  it('parses ratios', () => {
    expect(parseAspectRatio('16:9')).toEqual([16, 9]);
    for (const bad of ['16', '16:9:1', 'a:b', '12345:1', '0:5', '', null]) {
      expect(() => parseAspectRatio(bad)).toThrow(/Aspect ratio/);
    }
    expect(cropBox(pattern(4, 4), 0, 0, 4, 4)).toMatchObject({ width: 4 });
  });

  it('parses ratios: strip, digits only, then an integer', () => {
    // Arabic-Indic digits are decimal: the digit check and the parse take them
    expect(parseAspectRatio('\u0661\u0666:\u0669')).toEqual([16, 9]);
    expect(parseAspectRatio('\u0661\u0662\u0663\u0664:1')).toEqual([1234, 1]); // four code points
    // strip() takes U+001C and U+0085 but not U+FEFF, the reverse of JavaScript's trim()
    expect(parseAspectRatio('\u001c16:9\u001f')).toEqual([16, 9]);
    expect(parseAspectRatio('\u008516:9')).toEqual([16, 9]);
    expect(() => parseAspectRatio('\ufeff16:9')).toThrow(
      "Aspect ratio must look like '16:9', got '\\ufeff16:9'.",
    );
    // a superscript passes the digit check but is no integer: the message is the parse's own
    expect(() => parseAspectRatio('\u00b2:1')).toThrow(
      "invalid literal for int() with base 10: '\u00b2'",
    );
    expect(() => parseAspectRatio('16:\u2460')).toThrow(
      "invalid literal for int() with base 10: '\u2460'",
    );
    // the length is in code points, and signs, underscores and inner spaces fail the digit check
    for (const bad of [
      '\u{1D7D9}\u{1D7D9}\u{1D7D9}\u{1D7D9}\u{1D7D9}:1',
      '+1:1',
      '1_0:1',
      '1 :1',
      '1:'.repeat(3),
    ]) {
      expect(() => parseAspectRatio(bad), bad).toThrow('Aspect ratio must look like');
    }
    expect(parseAspectRatio('\u{1D7D9}\u{1D7DA}:1')).toEqual([12, 1]); // two astral digits are two code points
    // a long value is refused without counting all of it
    expect(() => parseAspectRatio(`${'1'.repeat(1 << 20)}:1`)).toThrow(
      'Aspect ratio must look like',
    );
    // the message quotes the value, escaped
    expect(() => parseAspectRatio("it's:1")).toThrow(`got "it's:1".`);
    expect(() => parseAspectRatio('a\tb\u0000\\:1')).toThrow("got 'a\\tb\\x00\\\\:1'.");
    expect(() => parseAspectRatio('a\u200b\u{E0001}:1')).toThrow("got 'a\\u200b\\U000e0001:1'.");
    expect(() => parseAspectRatio('0:5')).toThrow(
      "Aspect ratio parts must be positive, got '0:5'.",
    );
    expect(() => parseAspectRatio(null)).toThrow('got None.');
    expect(() => parseAspectRatio(false)).toThrow('got False.');
    expect(() => parseAspectRatio(true)).toThrow('got True.');
    expect(() => parseAspectRatio(16)).toThrow('got 16.');
  });
});

describe('rotation, flips and EXIF orientation (exact)', () => {
  const r = pattern(5, 3);
  it('rotate_fixed turns counter-clockwise', () => {
    const r90 = rotateFixed(r, 90);
    expect([r90.width, r90.height]).toEqual([3, 5]);
    expect(sample(r90, 0, 0)).toEqual(sample(r, 4, 0)); // the top-right corner comes to the top-left
    expect(sample(rotateFixed(r, 180), 0, 0)).toEqual(sample(r, 4, 2));
    expect(sample(rotateFixed(r, 270), 0, 0)).toEqual(sample(r, 0, 2));
    expect(() => rotateFixed(r, 45)).toThrow(
      'Fixed rotation angle must be 90, 180, or 270 — got 45',
    );
  });

  it('flips, and the eight orientations are what the table says', () => {
    expect(sample(flipHorizontal(r), 0, 0)).toEqual(sample(r, 4, 0));
    expect(sample(flipVertical(r), 0, 0)).toEqual(sample(r, 0, 2));
    expect(sample(transpose(r, 'transpose'), 1, 0)).toEqual(sample(r, 0, 1));
    expect(sample(transpose(r, 'transverse'), 0, 0)).toEqual(sample(r, 4, 2));
    expect(applyExifOrientation(r, 1)).toBe(r);
    expect(applyExifOrientation(r, 9)).toBe(r);
    expect(applyExifOrientation(r, 6)).toMatchObject({ width: 3, height: 5 });
    expect(validOrientation(8)).toBe(8);
    for (const bad of [0, 9, 2.5, '6', null]) expect(validOrientation(bad)).toBe(1);
    // an RGBA raster turns with its alpha
    expect(sample(rotateFixed(pattern(5, 3, 4), 90), 0, 0)).toEqual(sample(pattern(5, 3, 4), 4, 0));
  });

  it('rotate_arbitrary expands the canvas and fills the corners', () => {
    const out = rotateArbitrary(solid(100, 50, [10, 20, 30]), 30, true, [255, 0, 0]);
    expect([out.width, out.height]).toEqual([112, 94]);
    expect(sample(out, 0, 0)).toEqual([255, 0, 0]);
    expect(sample(out, 56, 47)).toEqual([10, 20, 30]);
    const rgba = rotateArbitrary(solid(100, 50, [10, 20, 30], 99), 30, true, [255, 0, 0]);
    expect(sample(rgba, 0, 0)).toEqual([255, 0, 0, 255]); // an opaque fill
    expect(sample(rgba, 56, 47)).toEqual([10, 20, 30, 99]);
    const same = rotateArbitrary(solid(100, 50, [10, 20, 30]), 20, false);
    expect([same.width, same.height]).toEqual([100, 50]);
    expect(sample(same, 0, 0)).toEqual([0, 0, 0]);
  });

  it('rotate_arbitrary turns multiples of 90 exactly, and refuses a canvas past the limits', () => {
    const p = pattern(6, 4);
    expect(rotateArbitrary(p, 360)).toBe(p);
    expect(rotateArbitrary(p, 0)).toBe(p);
    expect(sample(rotateArbitrary(p, 180), 0, 0)).toEqual(sample(p, 5, 3));
    expect(rotateArbitrary(p, 90)).toMatchObject({ width: 4, height: 6 });
    expect(rotateArbitrary(p, -90)).toMatchObject({ width: 4, height: 6 });
    expect(rotateArbitrary(pattern(4, 4), 90, false)).toMatchObject({ width: 4, height: 4 });
    expect(rotateArbitrary(p, 90, false)).toMatchObject({ width: 6, height: 4 }); // no expand: the canvas stays
    expect(() => rotateArbitrary(pattern(8000, 6000), 45)).toThrow(
      /Rotating a 8000x6000 image by 45 degrees is refused/,
    );
    expect(rotationMatrix(100, 50, 0, true).size).toEqual([100, 50]);
  });
});

describe('canvas', () => {
  it('adds a border of the given colour, alpha 255 for RGBA', () => {
    const out = addBorder(solid(10, 6, [1, 2, 3]), 4, [9, 8, 7]);
    expect([out.width, out.height]).toEqual([18, 14]);
    expect(sample(out, 0, 0)).toEqual([9, 8, 7]);
    expect(sample(out, 4, 4)).toEqual([1, 2, 3]);
    expect(sample(addBorder(solid(2, 2, [1, 2, 3], 5), 1, [9, 8, 7]), 0, 0)).toEqual([
      9, 8, 7, 255,
    ]);
    expect(sample(addBorder(solid(2, 2, [1, 2, 3], 5), 1, [9, 8, 7, 40]), 0, 0)).toEqual([
      9, 8, 7, 40,
    ]);
    const same = solid(2, 2, [1, 1, 1]);
    expect(addBorder(same, 0)).toBe(same);
    expect(() => addBorder(solid(10, 10, [0, 0, 0]), 6000)).toThrow(
      /A 6000 px border on a 10x10 image is refused/,
    );
  });

  it('pads to an aspect ratio, never cropping', () => {
    const wide = aspectRatioPad(solid(200, 100, [5, 5, 5]), '1:1', [1, 2, 3]);
    expect([wide.width, wide.height]).toEqual([200, 200]);
    expect(sample(wide, 0, 0)).toEqual([1, 2, 3]);
    expect(sample(wide, 0, 50)).toEqual([5, 5, 5]);
    const tall = aspectRatioPad(solid(100, 200, [5, 5, 5]), '16:9');
    expect([tall.width, tall.height]).toEqual([355, 200]);
    const at = solid(160, 90, [5, 5, 5]);
    expect(aspectRatioPad(at, '16:9')).toBe(at);
    for (const bad of ['16', '16:9:1', 'a:b', '0:5', '5:-2', '1.5:2'])
      expect(aspectRatioPad(at, bad)).toBe(at);
    expect(() => aspectRatioPad(solid(10000, 10, [0, 0, 0]), '1:100')).toThrow(/is refused/);
    expect(() => aspectRatioPad(solid(10, 10000, [0, 0, 0]), '100:1')).toThrow(/is refused/);
  });

  it('crops to a circle: transparent outside with an anti-aliased edge, the cut-away colour cleared', () => {
    const out = circleCrop(solid(40, 30, [200, 100, 50]));
    expect([out.width, out.height, out.channels]).toEqual([30, 30, 4]);
    expect(sample(out, 15, 15)).toEqual([200, 100, 50, 255]);
    expect(sample(out, 0, 0)).toEqual([0, 0, 0, 0]);
    const edge = sample(out, 15, 0);
    expect(edge[3]).toBeGreaterThan(0);
    const mask = circleMask(30);
    expect(mask[15 * 30 + 15]).toBe(255);
    expect(mask[0]).toBe(0);
  });

  it('fills the outside for JPEG and keeps an existing alpha inside', () => {
    const flat = circleCrop(solid(20, 20, [200, 100, 50]), [0, 0, 255]);
    expect(flat.channels).toBe(3);
    expect(sample(flat, 0, 0)).toEqual([0, 0, 255]);
    expect(sample(flat, 10, 10)).toEqual([200, 100, 50]);
    const keep = circleCrop(solid(20, 20, [200, 100, 50], 100));
    expect(sample(keep, 10, 10)).toEqual([200, 100, 50, 100]);
    const flatAlpha = circleCrop(solid(20, 20, [200, 100, 50], 0), [0, 0, 255]);
    expect(sample(flatAlpha, 10, 10)).toEqual([0, 0, 255]);
  });
});

describe('upscale resampling', () => {
  it('multiplies the size, with the refusals', async () => {
    const out = await upscaleResample(pattern(10, 8, 4), 3);
    expect([out.width, out.height, out.channels]).toEqual([30, 24, 4]);
    await expect(upscaleResample(pattern(10, 8), 5)).rejects.toThrow(
      'Unsupported scale factor 5. Supported: [2, 3, 4]',
    );
    await expect(upscaleResample(pattern(4000, 4000), 4)).rejects.toThrow(
      'Upscale x4 of a 4000x4000 image is refused',
    );
  });
});
