// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { sharpCodec, type Codec, type PixelImage } from '../src/codec.js';
import { summarizeExif, withoutHeaders, type ExifSummary } from '../src/exif-tags.js';
import {
  checkChromaticAberration,
  checkColorCorrelation,
  checkEdgeConsistency,
  checkExifPresence,
  checkFrequencySpectrum,
  checkJpegArtifacts,
  checkJpegDoubleCompression,
  checkNoiseUniformity,
  checkSaturation,
  checkVignetting,
  computeHeuristicScore,
  grayOf,
  testScore,
} from '../src/score.js';

const corpus = (name: string): Uint8Array =>
  new Uint8Array(readFileSync(new URL(`./corpus/${name}`, import.meta.url)));

/** A little- or big-endian TIFF block with the given 0th-IFD entries `[tag, type, count, valueOrOffset]` and extras. */
function tiff(
  entries: [number, number, number, number][],
  options: {
    big?: boolean;
    headers?: number;
    next?: number;
    sub?: Record<number, [number, number, number, number][]>;
  } = {},
): Uint8Array {
  const big = options.big ?? false;
  const parts: number[] = [];
  const u16 = (v: number): void =>
    void (big ? parts.push(v >> 8, v & 255) : parts.push(v & 255, v >> 8));
  const u32 = (v: number): void =>
    void (big
      ? parts.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255)
      : parts.push(v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255));
  parts.push(...(big ? [0x4d, 0x4d, 0, 0x2a] : [0x49, 0x49, 0x2a, 0]));
  u32(8);
  const writeIfd = (list: [number, number, number, number][], next: number): void => {
    u16(list.length);
    for (const [tag, type, count, value] of list) {
      u16(tag);
      u16(type);
      u32(count);
      if (type === 3 && count === 1) {
        u16(value);
        u16(0);
      } else u32(value);
    }
    u32(next);
  };
  const first = 8;
  const extra = options.sub ?? {};
  const zeroth = entries.map((e) => [...e] as [number, number, number, number]);
  writeIfd(zeroth, options.next ?? 0);
  for (const [offset, list] of Object.entries(extra)) {
    while (parts.length < Number(offset)) parts.push(0);
    writeIfd(list, 0);
  }
  void first;
  const block = Uint8Array.from(parts);
  const prefix = new Uint8Array((options.headers ?? 0) * 6);
  for (let i = 0; i < (options.headers ?? 0); i++)
    prefix.set([0x45, 0x78, 0x69, 0x66, 0, 0], i * 6);
  return Uint8Array.from([...prefix, ...block]);
}

describe('the EXIF tag counter', () => {
  it('counts the known tags of each IFD and follows the pointers', () => {
    const exifIfd: [number, number, number, number][] = [
      [36867, 2, 20, 200], // DateTimeOriginal
      [42036, 2, 5, 200], // LensModel
      [37121, 7, 4, 200],
      [40960, 7, 4, 200],
      [41728, 7, 1, 1],
    ];
    const block = tiff(
      [
        [271, 2, 5, 200], // Make
        [272, 2, 5, 200], // Model
        [34665, 4, 1, 100], // Exif IFD pointer
        [0x9999, 3, 1, 1], // unknown tag: not counted
        [271, 2, 5, 200], // repeated: counted once
      ],
      { sub: { 100: exifIfd }, headers: 1 },
    );
    const summary = summarizeExif(block);
    expect(summary.valid).toBe(true);
    expect(summary.tags['0th']?.size).toBe(3);
    expect(summary.tags.Exif?.size).toBe(5);
    expect(summary.hasThumbnail).toBe(false);
    expect(withoutHeaders(block)[0]).toBe(0x49);
  });

  it('reads big-endian blocks, a thumbnail IFD, and refuses what is oversized or broken', () => {
    const block = tiff([[271, 2, 5, 200]], {
      big: true,
      next: 60,
      sub: {
        60: [
          [513, 4, 1, 10],
          [514, 4, 1, 20],
          [259, 3, 1, 6],
        ],
      },
    });
    const summary = summarizeExif(block);
    expect(summary.tags['1st']?.size).toBe(3);
    expect(summary.hasThumbnail).toBe(true);
    expect(summarizeExif(new Uint8Array(0)).valid).toBe(false);
    expect(summarizeExif(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8])).valid).toBe(false);
    expect(
      summarizeExif(Uint8Array.from([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 0xff, 0xff])).valid,
    ).toBe(false); // 65,535 entries
    expect(summarizeExif(Uint8Array.from([0x49, 0x49, 0x2a, 0, 4, 0, 0, 0])).valid).toBe(false); // IFD offset inside the header
    expect(summarizeExif(Uint8Array.from([0x49, 0x49, 0x2a, 0])).valid).toBe(false);
  });

  it('skips unreadable values without failing', () => {
    const block = tiff([
      [271, 2, 100000, 200], // text too long
      [282, 11, 1, 0], // FLOAT is skipped
      [283, 5, 1, 99999], // offset outside the block
      [296, 3, 0, 0], // zero count
    ]);
    const summary = summarizeExif(block);
    expect(summary.valid).toBe(true);
    expect(summary.tags['0th']?.size).toBe(4);
  });
});

describe('the EXIF test branches', () => {
  const summary =
    (tags: ExifSummary['tags'], hasThumbnail = false): (() => ExifSummary) =>
    () => ({ valid: true, tags, hasThumbnail });
  const set = (n: number, from = 1): Set<number> =>
    new Set(Array.from({ length: n }, (_, i) => from + i));
  const block = Uint8Array.from([1, 2, 3]);

  it('scores a missing block by the format', () => {
    expect(checkExifPresence('jpeg', false, null, summarizeExif)).toBe(0.9);
    expect(checkExifPresence('mpo', false, null, summarizeExif)).toBe(0.9); // an MPO counts as a JPEG
    expect(checkExifPresence('other', false, null, summarizeExif)).toBe(0.5);
    expect(checkExifPresence('png', false, null, summarizeExif)).toBe(0.5);
    expect(checkExifPresence('webp', true, new Uint8Array(0), summarizeExif)).toBe(0.9);
    expect(checkExifPresence('webp', false, null, summarizeExif)).toBe(0.5);
    expect(
      checkExifPresence('jpeg', false, block, () => ({
        valid: false,
        tags: {},
        hasThumbnail: false,
      })),
    ).toBe(0.5);
  });

  it('scores by field count and structural bonuses', () => {
    expect(checkExifPresence('jpeg', false, block, summary({ '0th': set(0) }))).toBe(0.9);
    expect(checkExifPresence('jpeg', false, block, summary({ '0th': set(3) }))).toBe(0.6);
    expect(checkExifPresence('jpeg', false, block, summary({ '0th': set(10) }))).toBe(0.3);
    expect(checkExifPresence('jpeg', false, block, summary({ '0th': set(20) }))).toBeCloseTo(
      0.1,
      12,
    );
    const full = summary(
      {
        '0th': set(10),
        GPS: set(5),
        '1st': set(3),
        Exif: new Set([42036, 37121, 40960, 41728]),
      },
      true,
    );
    expect(checkExifPresence('jpeg', false, block, full)).toBeCloseTo(0.02, 12);
    expect(
      checkExifPresence('jpeg', false, block, summary({ '0th': set(16), Exif: new Set([42034]) })),
    ).toBeCloseTo(0.08, 12);
  });
});

const grey = (w: number, h: number, f: (x: number, y: number) => number): Uint8Array =>
  Uint8Array.from({ length: w * h }, (_, i) => f(i % w, Math.floor(i / w)));
const rgb = (w: number, h: number, f: (x: number, y: number, c: number) => number): PixelImage => ({
  width: w,
  height: h,
  channels: 3,
  data: Uint8Array.from({ length: w * h * 3 }, (_, i) =>
    f(Math.floor(i / 3) % w, Math.floor(i / 3 / w), i % 3),
  ),
});

describe('the pixel tests on small inputs', () => {
  it('give the neutral score below their minimum sizes', () => {
    const g = grey(10, 10, () => 5);
    const im = rgb(10, 10, () => 5);
    expect(checkJpegArtifacts(g, 10, 10, 'jpeg')).toBe(0.5);
    expect(checkNoiseUniformity(g, 10, 10)).toBe(0.5);
    expect(checkFrequencySpectrum(g, 10, 10)).toBe(0.5);
    expect(checkColorCorrelation(im)).toBe(0.5);
    expect(checkChromaticAberration(im)).toBe(0.5);
    expect(checkVignetting(g, 10, 10)).toBe(0.5);
    expect(checkEdgeConsistency(g, 10, 10)).toBe(0.5);
    expect(checkSaturation(im)).toBe(0.5);
    expect(
      checkJpegArtifacts(
        grey(40, 40, () => 1),
        40,
        40,
        'png',
      ),
    ).toBe(0.5);
  });

  it('handle flat images and degenerate statistics', () => {
    const flat = grey(200, 200, () => 100);
    expect(checkJpegArtifacts(flat, 200, 200, 'jpeg')).toBe(0.5);
    expect(checkNoiseUniformity(flat, 200, 200)).toBe(0.9);
    expect(checkEdgeConsistency(flat, 200, 200)).toBe(0.5);
    expect(
      checkVignetting(
        grey(200, 200, () => 0),
        200,
        200,
      ),
    ).toBe(0.5);
    expect(checkSaturation(rgb(100, 100, () => 90))).toBe(0.5);
    expect(checkColorCorrelation(rgb(100, 100, () => 90))).toBeCloseTo(0.9, 6);
    expect(checkChromaticAberration(rgb(200, 200, () => 90))).toBe(0.5);
    expect(checkFrequencySpectrum(flat, 200, 200)).toBeGreaterThan(0);
  });

  it('read structure: blocks, vignetting, fringing, saturation, gray images', () => {
    // 8-pixel blocks of different brightness: boundary gradients dominate
    const blocks = grey(
      160,
      160,
      (x, y) => 50 + (x % 8) + (y % 8) + (((x >> 3) + (y >> 3)) % 2) * 60,
    );
    expect(checkJpegArtifacts(blocks, 160, 160, 'jpeg')).toBeLessThan(0.2);
    const vignetted = grey(
      200,
      200,
      (x, y) => 200 - Math.round(((x - 100) ** 2 + (y - 100) ** 2) / 120),
    );
    expect(checkVignetting(vignetted, 200, 200)).toBeLessThan(0.2);
    const noisy = rgb(
      200,
      200,
      (x, y, c) => (((x * 7919 + y * 104729 + c * 31) * 2654435761) >>> 24) & 255,
    );
    expect(checkColorCorrelation(noisy)).toBeLessThan(0.2);
    expect(checkChromaticAberration(noisy)).toBeGreaterThan(0);
    expect(checkSaturation(noisy)).toBeGreaterThan(0);
    expect(
      checkEdgeConsistency(
        grey(200, 200, (x, y) => (x * y) & 255),
        200,
        200,
      ),
    ).toBeGreaterThan(0);
    const g1 = {
      width: 100,
      height: 100,
      channels: 1 as const,
      data: grey(100, 100, (x, y) => (x * 3 + y * 5) & 255),
    };
    expect(checkSaturation(g1)).toBe(0.5);
    expect(grayOf(g1)).toBe(g1.data);
    expect(grayOf(rgb(2, 1, (x) => x * 100))).toEqual(Uint8Array.from([0, 100]));
  });
});

describe('the double-compression test', () => {
  const photo = rgb(
    96,
    96,
    (x, y, c) => 120 + Math.round(60 * Math.sin(x / 7 + c) * Math.cos(y / 9)),
  );

  it('reads the error curve of a real JPEG round trip', async () => {
    const score = await checkJpegDoubleCompression(photo, 'jpeg', sharpCodec);
    expect(score).toBeGreaterThanOrEqual(0.1);
    expect(score).toBeLessThanOrEqual(0.8);
    expect(await checkJpegDoubleCompression(photo, 'png', sharpCodec)).toBe(0.5);
    expect(
      await checkJpegDoubleCompression(
        rgb(20, 20, () => 1),
        'jpeg',
        sharpCodec,
      ),
    ).toBe(0.5);
  });

  it('copes with a gray source, a size change and a lossless codec', async () => {
    const g: PixelImage = {
      width: 96,
      height: 96,
      channels: 1,
      data: grey(96, 96, (x, y) => (x * 2 + y) & 255),
    };
    expect(await checkJpegDoubleCompression(g, 'jpeg', sharpCodec)).toBeGreaterThan(0);
    const wrongSize: Codec = {
      ...sharpCodec,
      decodeJpeg: async () => ({ width: 5, height: 5, channels: 3, data: new Uint8Array(75) }),
    };
    expect(await checkJpegDoubleCompression(photo, 'jpeg', wrongSize)).toBe(0.5);
    const lossless: Codec = {
      ...sharpCodec,
      encodeJpeg: async (img) => img.data,
      decodeJpeg: async (b) => ({ ...photo, data: b }),
    };
    expect(await checkJpegDoubleCompression(photo, 'jpeg', lossless)).toBe(0.5);
    const colour: Codec = { ...sharpCodec, decodeJpeg: async () => photo };
    expect(await checkJpegDoubleCompression(g, 'jpeg', colour)).toBeGreaterThanOrEqual(0.1);
    // a curve with a dip in the middle (a second compression at a known quality) scores as natural
    let call = 0;
    const dips = [10, 8, 6, 3, 6, 7, 8, 9];
    const curve: Codec = {
      ...sharpCodec,
      encodeJpeg: async (img) => img.data,
      decodeJpeg: async (b) => ({
        ...photo,
        data: Uint8Array.from(b, (v) => Math.min(255, v + (dips[call++ % 8] as number))),
      }),
    };
    const dipScore = await checkJpegDoubleCompression(photo, 'jpeg', curve);
    expect(dipScore).toBeGreaterThanOrEqual(0.1);
    expect(dipScore).toBeLessThan(0.8);
  });

  it('stops when the signal aborts', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      checkJpegDoubleCompression(photo, 'jpeg', sharpCodec, controller.signal),
    ).rejects.toThrow();
  });
});

describe('the composite', () => {
  it('skips the JPEG tests for other formats and spreads their weight', async () => {
    const result = await computeHeuristicScore(corpus('syn_smooth.png'), { codec: sharpCodec });
    const skipped = result.tests.filter((t) => t.skipped).map((t) => t.key);
    expect(skipped).toEqual(['jpeg_artifacts', 'jpeg_double_compression']);
    const weight = result.tests.reduce((s, t) => s + t.weight, 0);
    expect(weight).toBeCloseTo(1, 4);
  });

  it('uses the neutral score for a test that throws, and propagates an abort', async () => {
    const log = vi.fn();
    const boom = (): never => {
      throw new Error('broken');
    };
    const result = await computeHeuristicScore(corpus('fixtures_exif_gps.jpg'), {
      codec: sharpCodec,
      summarizeExif: boom,
      log,
    });
    expect(result.tests.find((t) => t.key === 'exif_presence')?.score).toBe(0.5);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('exif_presence'));
    const controller = new AbortController();
    controller.abort();
    await expect(
      computeHeuristicScore(corpus('syn_smooth.jpg'), {
        codec: sharpCodec,
        signal: controller.signal,
      }),
    ).rejects.toThrow();
  });

  it('refuses bytes that are not an image', async () => {
    await expect(
      computeHeuristicScore(new Uint8Array([1, 2, 3, 4]), { codec: sharpCodec }),
    ).rejects.toThrow();
  });

  it("takes pixels' guards: a format outside the five and a polyglot are refused before decoding", async () => {
    const bmp = Buffer.concat([Buffer.from('BM', 'latin1'), Buffer.alloc(56)]);
    await expect(sharpCodec.decode(new Uint8Array(bmp))).rejects.toMatchObject({
      code: 'invalid_image',
    });
    // PNG magic bytes in front of a JPEG: libvips would pick the JPEG loader, so the file is refused
    const jpeg = corpus('fixtures_exif_gps.jpg');
    const polyglot = new Uint8Array([0x89, 0x50, 0x4e, 0x47, ...jpeg.subarray(4)]);
    await expect(sharpCodec.decode(polyglot)).rejects.toMatchObject({ code: 'invalid_image' });
  });

  it("loses the format on a mode conversion: a CMYK TIFF has no EXIF block, a palette PNG is 'other'", async () => {
    const rgb = Buffer.alloc(16 * 16 * 3, 90);
    const raw = { raw: { width: 16, height: 16, channels: 3 as const } };
    const tiff = await sharp(rgb, raw)
      .withExif({ IFD0: { Make: 'Canon' } })
      .toColourspace('cmyk')
      .tiff()
      .toBuffer();
    const cmyk = await sharpCodec.decode(new Uint8Array(tiff));
    expect([cmyk.format, cmyk.exif, cmyk.channels, cmyk.tagged]).toEqual(['other', null, 3, false]);
    const png = await sharp(rgb, raw).png({ palette: true }).toBuffer();
    expect((await sharpCodec.decode(new Uint8Array(png))).format).toBe('other');
    const plain = await sharp(rgb, raw).tiff().toBuffer();
    const kept = await sharpCodec.decode(new Uint8Array(plain));
    expect([kept.format, kept.exif?.byteLength]).toEqual(['tiff', plain.byteLength]);
  });

  it('reads an unsound embedded profile as untagged, as pixels ignores it', async () => {
    const bytes = corpus('fixtures_gradient_icc_adobergb.jpg').slice();
    const at = Buffer.from(bytes).indexOf('acsp', 0, 'latin1');
    expect(at).toBeGreaterThan(0);
    bytes.set([0x78, 0x78, 0x78, 0x78], at); // the profile's signature
    const decoded = await sharpCodec.decode(bytes);
    expect(decoded.tagged).toBe(false);
    expect((await decoded.toSrgb()).data).toBe(decoded.data);
  });

  it('decodes each upload format and an embedded profile', async () => {
    const jpeg = await sharpCodec.decode(corpus('fixtures_gradient_icc_adobergb.jpg'));
    expect(jpeg.tagged).toBe(true);
    const raw = jpeg.data.slice(0);
    const srgb = await jpeg.toSrgb();
    expect(Buffer.from(srgb.data).equals(Buffer.from(raw))).toBe(false);
    const untagged = await sharpCodec.decode(corpus('syn_smooth.png'));
    expect(untagged.tagged).toBe(false);
    expect((await untagged.toSrgb()).data).toBe(untagged.data);
    expect((await sharpCodec.decode(corpus('syn_tiff.tiff'))).exif).not.toBeNull();
    expect((await sharpCodec.decode(corpus('syn_grey.png'))).channels).toBe(1);
    expect((await sharpCodec.decode(corpus('syn_rgba.png'))).channels).toBe(3);
    expect((await sharpCodec.decode(corpus('fixtures_gradient.avif'))).format).toBe('avif');
    expect((await sharpCodec.decode(corpus('syn_webp.webp'))).format).toBe('webp');
    const exif = await sharpCodec.decode(corpus('fixtures_exif_gps.jpg'));
    expect(summarizeExif(exif.exif as Uint8Array).tags.GPS?.size).toBeGreaterThan(0);
  });
});

describe("a test's stored score", () => {
  it('rounds to 4 places, ties to even, and makes a non-finite score the neutral 0.5', () => {
    expect(testScore(0.03125)).toBe(0.0312); // an exact tie: toFixed would give 0.0313
    expect(testScore(0.03135)).toBe(0.0314); // not a tie in binary: the nearest decimal
    expect(testScore(0.123456)).toBe(0.1235);
    // a stored NaN would clamp the composite to 1.0; the neutral score is taken instead
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(testScore(bad)).toBe(0.5);
    }
  });
});
