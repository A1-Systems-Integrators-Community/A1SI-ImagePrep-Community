// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  DECODE_FORMATS,
  ImageSafetyError,
  StepError,
  cmykToRgb,
  decode,
  insertIccIntoJpeg,
  openChecked,
  probe,
  profileBytes,
  sniff,
} from '../src/index.js';
import { fixture, sample } from './helpers.js';

describe('probe', () => {
  it('reads the header: format, size, mode, profile, orientation', async () => {
    const p = await probe(fixture('orient_6.jpg'));
    expect(p).toMatchObject({
      format: 'jpeg',
      width: 160,
      height: 100,
      mode: 'RGB',
      orientation: 6,
      bitDepth: 8,
    });
    expect(p.hasAlpha).toBe(false);
    expect((await probe(fixture('gradient_icc_adobergb.jpg'))).icc?.length).toBeGreaterThan(100);
    expect(await probe(fixture('transparent.png'))).toMatchObject({ mode: 'RGBA', hasAlpha: true });
    expect((await probe(fixture('grey.jpg'))).mode).toBe('L');
    expect((await probe(fixture('la.png'))).mode).toBe('LA');
    expect((await probe(fixture('palette_trans.png'))).mode).toBe('P');
    expect(await probe(fixture('cmyk_photo.jpg'))).toMatchObject({ mode: 'CMYK' });
    expect(await probe(fixture('grey16.png'))).toMatchObject({ mode: 'I;16', bitDepth: 16 });
    expect((await probe(fixture('float32.tiff'))).mode).toBe('F');
    expect(DECODE_FORMATS).toContain('AVIF');
  });

  it('names the format from the first bytes, and nothing else', () => {
    expect(sniff(fixture('gradient.jpg'))).toBe('jpeg');
    expect(sniff(fixture('gradient.png'))).toBe('png');
    expect(sniff(fixture('gradient.webp'))).toBe('webp');
    expect(sniff(fixture('gradient.avif'))).toBe('avif');
    expect(sniff(fixture('gradient.tiff'))).toBe('tiff');
    expect(sniff(Uint8Array.from([0x4d, 0x4d, 0, 0x2a]))).toBe('tiff');
    expect(sniff(new TextEncoder().encode('BM....'))).toBeNull();
    expect(sniff(new Uint8Array(0))).toBeNull();
  });

  it('refuses an unknown format before any decoder runs, and a corrupt file with a message', async () => {
    await expect(probe(new TextEncoder().encode('BM..........'))).rejects.toMatchObject({
      message: 'File is not a valid image.',
      code: 'invalid_image',
    });
    await expect(probe(fixture('gradient.jpg').subarray(0, 200))).rejects.toThrow(
      'File is not a valid image.',
    );
  });

  it('refuses a file past the size limit and a header past the dimension limits, without decoding', async () => {
    await expect(probe(fixture('gradient.jpg'), 100)).rejects.toThrow(
      /exceeds the maximum allowed size/,
    );
    const wide = await sharp({
      create: { width: 10001, height: 1, channels: 3, background: '#000' },
    })
      .png()
      .toBuffer();
    await expect(probe(new Uint8Array(wide))).rejects.toMatchObject({
      code: 'refused_before_decoding',
      message: expect.stringContaining(
        'The source image is refused before decoding: Image dimensions 10001x1',
      ),
    });
    await expect(decode(new Uint8Array(wide))).rejects.toBeInstanceOf(ImageSafetyError);
  });

  it('hands out a pipeline that enforces the pixel limit itself', async () => {
    const out = await openChecked(fixture('gradient.png'))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(out.info).toMatchObject({ width: 400, height: 300 });
  });
});

describe('decode', () => {
  it('returns RGB or RGBA, upright, with nothing recorded for a plain RGB file', async () => {
    const d = await decode(fixture('gradient.png'));
    expect(d).toMatchObject({
      orientation: 1,
      change: null,
      format: 'png',
      recordOrientation: false,
    });
    expect(d.raster).toMatchObject({
      width: 400,
      height: 300,
      channels: 3,
      depth: 8,
      colourSpace: 'srgb',
    });
  });

  it('turns every EXIF orientation upright and records it, except a TIFF', async () => {
    for (let o = 1; o <= 8; o++) {
      const d = await decode(fixture(`orient_${o}.jpg`));
      expect(d.orientation).toBe(o);
      expect(d.recordOrientation).toBe(o > 1);
      expect([d.raster.width, d.raster.height]).toEqual(o >= 5 ? [100, 160] : [160, 100]);
    }
    expect((await decode(fixture('gradient.tiff'))).recordOrientation).toBe(false);
  });

  it('brings 16-bit RGB down to its high byte and reports it', async () => {
    const png16 = await sharp({
      create: { width: 3, height: 2, channels: 3, background: { r: 200, g: 100, b: 50 } },
    })
      .toColourspace('rgb16')
      .png()
      .toBuffer();
    const d = await decode(new Uint8Array(png16));
    expect(d.change).toEqual({ from_mode: 'RGB', to_mode: 'RGB', source_bits: 16, bits: 8 });
    expect(sample(d.raster, 1, 1)).toEqual([200, 100, 50]);
  });

  it('turns gray, gray 16-bit, gray with alpha and palette images into RGB or RGBA', async () => {
    expect((await decode(fixture('grey.jpg'))).change).toEqual({ from_mode: 'L', to_mode: 'RGB' });
    expect((await decode(fixture('la.png'))).raster.channels).toBe(4);
    expect((await decode(fixture('palette_trans.png'))).change).toEqual({
      from_mode: 'P',
      to_mode: 'RGBA',
    });
    const g16 = await decode(fixture('grey16.png'));
    expect(g16.change).toMatchObject({ from_mode: 'I;16', source_bits: 16, method: 'scaled' });
    expect(g16.raster.channels).toBe(3);
  });

  it('refuses 32-bit float images with a clear message', async () => {
    await expect(decode(fixture('float32.tiff'))).rejects.toThrow(
      '32-bit floating-point images are not supported; convert to 8 or 16 bits first.',
    );
  });

  it('converts CMYK without a profile with the plain formula, and says so', async () => {
    const d = await decode(fixture('cmyk_photo.jpg'));
    expect(d.change).toEqual({ from_mode: 'CMYK', to_mode: 'RGB', method: 'formula' });
    expect(cmykToRgb(Uint8Array.from([32, 255, 128, 0]), 1, 1)).toEqual(
      Uint8Array.from([223, 0, 127]),
    );
    expect(cmykToRgb(Uint8Array.from([255, 255, 255, 255]), 1, 1)).toEqual(
      Uint8Array.from([0, 0, 0]),
    );
  });

  it('converts CMYK with an embedded profile through it', async () => {
    const cmyk = await sharp(fixture('gradient.jpg')).withIccProfile('cmyk').jpeg().toBuffer();
    const d = await decode(new Uint8Array(cmyk));
    expect(d.raster.channels).toBe(3);
    expect(d.change?.['from_mode']).toBe('CMYK');
    const p3 = await decode(new Uint8Array(cmyk), 'display_p3');
    expect(p3.change?.['icc_to']).toBe('Display P3');
  });

  it('converts a tagged source into the working space and records both names', async () => {
    const a = await decode(fixture('gradient_icc_adobergb.jpg'));
    expect(a.change).toMatchObject({
      from_mode: 'RGB',
      icc_from: expect.stringContaining('Adobe'),
      icc_to: 'sRGB',
    });
    const p3 = await decode(fixture('p3_tagged.jpg'), 'display_p3');
    expect(p3.change).toBeNull(); // already in the working space: left as it is
    expect(p3.raster.colourSpace).toBe('display-p3');
    const untagged = await decode(fixture('gradient.jpg'), 'adobe_rgb');
    expect(untagged.change).toMatchObject({
      icc_from: 'sRGB (untagged)',
      icc_to: 'Adobe RGB (1998)',
    });
    expect((await decode(fixture('gradient_icc_srgb.jpg'))).change).toBeNull();
  });

  it('ignores an unreadable profile and says so', async () => {
    const bad = insertIccIntoJpeg(fixture('gradient.jpg'), new Uint8Array(300).fill(7));
    const d = await decode(bad);
    expect(d.change).toMatchObject({ icc_ignored: 'unreadable profile' });
    const p3 = await decode(bad, 'display_p3');
    expect(p3.change).toMatchObject({ icc_ignored: 'unreadable profile', icc_to: 'Display P3' });
  });

  it('ignores a profile that reads but cannot be applied', async () => {
    const broken = Buffer.from(profileBytes('display_p3')!);
    broken.fill(0, 128 + 4 + 12 * 4, broken.length - 1); // the description stays; the colorants and curves go
    const jpeg = insertIccIntoJpeg(fixture('gradient.jpg'), broken);
    const d = await decode(jpeg);
    expect(d.change?.['icc_ignored']).toBeDefined();
    expect(d.raster.channels).toBe(3);
  });

  it('keeps an alpha channel', async () => {
    const d = await decode(fixture('transparent.webp'));
    expect(d.raster.channels).toBe(4);
    expect(d.change).toBeNull();
  });

  it('wraps what libvips refuses in a StepError', async () => {
    await expect(decode(fixture('corrupt.jpg'))).rejects.toBeInstanceOf(StepError);
  });
});
