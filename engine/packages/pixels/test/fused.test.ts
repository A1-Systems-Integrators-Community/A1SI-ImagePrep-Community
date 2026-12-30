// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// decodeResized: decode and resize in one libvips pass (the memory path of the 48 MP job). Same size and colour as
// decode then resize; the pixels agree within the resize goldens' class.
import { describe, expect, it } from 'vitest';
import {
  ImageSafetyError,
  StepError,
  decode,
  decodeResized,
  fusedFallbackAllowed,
  insertIccIntoJpeg,
  profileBytes,
  resize,
} from '../src/index.js';
import { fixture } from './helpers.js';

function meanDiff(a: Uint8Array, b: Uint8Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i]! - b[i]!);
  return s / a.length;
}

const opts = { width: 400, mode: 'fit' };

describe('decodeResized', () => {
  it('equals decode then resize in size and within a level in pixels', async () => {
    for (const name of ['hazy_landscape.jpg', 'gradient.png', 'gradient.webp', 'transparent.png']) {
      const fused = await decodeResized(fixture(name), 'srgb', opts);
      const two = await resize((await decode(fixture(name))).raster, opts);
      expect([fused.raster.width, fused.raster.height], name).toEqual([
        two.raster.width,
        two.raster.height,
      ]);
      expect(fused.raster.channels).toBe(two.raster.channels);
      expect(
        meanDiff(fused.raster.data as Uint8Array, two.raster.data as Uint8Array),
        name,
      ).toBeLessThan(1.5);
      expect(fused.fused).toBe(true);
    }
  });

  it('turns an EXIF orientation while it reads and plans the size from the upright image', async () => {
    const out = await decodeResized(fixture('orient_6.jpg'), 'srgb', { width: 50, mode: 'fit' });
    expect([out.raster.width, out.raster.height]).toEqual([50, 80]);
    expect(out.orientation).toBe(6);
    expect(out.recordOrientation).toBe(true);
  });

  it('records the conversion into a working space, tagged or not, and leaves a source already in it', async () => {
    const untagged = await decodeResized(fixture('gradient.jpg'), 'display_p3', opts);
    expect(untagged.change).toMatchObject({ icc_from: 'sRGB (untagged)', icc_to: 'Display P3' });
    expect(untagged.raster.colourSpace).toBe('display-p3');
    const adobe = await decodeResized(fixture('gradient_icc_adobergb.jpg'), 'srgb', opts);
    expect(adobe.change).toMatchObject({ icc_to: 'sRGB' });
    expect(adobe.fused).toBe(true);
    const adobeToP3 = await decodeResized(fixture('gradient_icc_adobergb.jpg'), 'display_p3', opts);
    expect(adobeToP3.change).toMatchObject({ icc_to: 'Display P3' });
    const same = await decodeResized(fixture('p3_tagged.jpg'), 'display_p3', {
      width: 80,
      mode: 'fit',
    });
    expect(same.change).toBeNull();
  });

  it('falls back to decode then resize for what it does not handle, with the same answer', async () => {
    const cmyk = await decodeResized(fixture('cmyk_photo.jpg'), 'srgb', opts);
    expect(cmyk.fused).toBe(false);
    expect(cmyk.change?.['method']).toBe('formula');
    expect(cmyk.raster.width).toBe(400);
    const bad = insertIccIntoJpeg(fixture('gradient.jpg'), new Uint8Array(300).fill(7));
    const ignored = await decodeResized(bad, 'srgb', opts);
    expect(ignored.fused).toBe(false);
    expect(ignored.change).toMatchObject({ icc_ignored: 'unreadable profile' });
    const broken = Buffer.from(profileBytes('display_p3')!);
    broken.fill(0, 128 + 4 + 12 * 4, broken.length - 1);
    const cannot = await decodeResized(
      insertIccIntoJpeg(fixture('gradient.jpg'), broken),
      'srgb',
      opts,
    );
    expect(cannot.change?.['icc_ignored']).toBeDefined();
  });

  it('keeps a source fit_down leaves alone, says so, and refuses a result past the limits first', async () => {
    const kept = await decodeResized(fixture('gradient.jpg'), 'srgb', {
      width: 1920,
      mode: 'fit_down',
    });
    expect(kept.kept).toEqual([400, 300]);
    expect(kept.raster.width).toBe(400);
    const none = await decodeResized(fixture('gradient.jpg'), 'srgb', {});
    expect(none.raster.width).toBe(400);
    await expect(
      decodeResized(fixture('gradient.jpg'), 'srgb', { width: 20000, height: 5, mode: 'exact' }),
    ).rejects.toThrow(/Resize to 20000x5 is refused/);
  });

  it('crops a fill in the same pass', async () => {
    const out = await decodeResized(fixture('hazy_landscape.jpg'), 'srgb', {
      width: 200,
      height: 200,
      mode: 'fill',
    });
    expect([out.raster.width, out.raster.height]).toEqual([200, 200]);
  });

  // The fused path used to retry ANY error by decoding at full size, a limit refusal included.
  it('falls back only for a profile it could not apply while converting; a limit or a corrupt file is final', async () => {
    const profile = new Error('vips_icc_transform: unable to load or parse profile');
    expect(fusedFallbackAllowed(profile, true)).toBe(true);
    expect(fusedFallbackAllowed(new Error('lcms: wrong input colour space'), true)).toBe(true);
    // not converting: nothing for the two-step path to ignore
    expect(fusedFallbackAllowed(profile, false)).toBe(false);
    for (const final of [
      new ImageSafetyError('Image has too many pixels', 'too_many_pixels'),
      new StepError('expected 3 channels, got 1'),
      new Error('Input image exceeds pixel limit'),
      new Error('VipsJpeg: Premature end of input file'),
      Object.assign(new Error('the job was cancelled (profile step)'), { name: 'AbortError' }),
      'a string',
    ]) {
      expect(fusedFallbackAllowed(final, true)).toBe(false);
    }
    // a truncated file through the fused path is refused, not decoded again by the two-step path
    const whole = fixture('gradient.jpg');
    await expect(
      decodeResized(whole.subarray(0, Math.floor(whole.length / 2)), 'srgb', opts),
    ).rejects.toThrow();
  });
});
