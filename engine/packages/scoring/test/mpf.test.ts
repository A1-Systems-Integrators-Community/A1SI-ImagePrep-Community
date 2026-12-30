// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { sharpCodec } from '../src/codec.js';
import { isMultiPictureJpeg, mpImageCount } from '../src/mpf.js';
import { computeHeuristicScore } from '../src/score.js';
import { jpeg, MPF_CASES, mpEntries, mpIndex, quantTag, entriesTag } from './mpf-cases.js';

const TWO = mpIndex([quantTag(2), entriesTag(mpEntries(2))]);
const mpfSegment = (index: number[]): number[] => {
  const body = [0x4d, 0x50, 0x46, 0, ...index];
  return [0xff, 0xe2, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
};
/** A real JPEG with an MPF segment right after SOI: it is MPO (the offsets are not followed). */
const withMpf = (file: Uint8Array, index = TWO): Uint8Array =>
  new Uint8Array([...file.subarray(0, 2), ...mpfSegment(index), ...file.subarray(2)]);

describe('MPO detection', () => {
  for (const c of MPF_CASES) {
    it(`${c.name}: ${c.format}`, () => {
      expect(isMultiPictureJpeg(c.bytes)).toBe(c.format === 'MPO');
    });
  }

  it('answers false for what is not a readable JPEG', () => {
    const ok = jpeg(mpfSegment(TWO));
    expect(isMultiPictureJpeg(ok)).toBe(true);
    expect(isMultiPictureJpeg(ok.subarray(1))).toBe(false); // no SOI
    // an unknown marker (FF 01) before the MPF segment: "no marker found"
    expect(isMultiPictureJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0x01, ...ok.subarray(2)]))).toBe(
      false,
    );
    // a segment whose length runs past the end, and one cut inside its length field
    expect(isMultiPictureJpeg(ok.subarray(0, 40))).toBe(false);
    expect(isMultiPictureJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0xe2, 0x00]))).toBe(false);
  });

  it('walks escapes and standalone markers, and stops at the end without SOS', () => {
    const seg = mpfSegment(TWO);
    // FF 00 (an escaped byte) and RST0 (standalone) before the segment; the file ends after it
    expect(isMultiPictureJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0xff, 0xd0, ...seg]))).toBe(
      true,
    );
    expect(isMultiPictureJpeg(new Uint8Array([0xff, 0xd8, ...seg, 0xff]))).toBe(true);
  });

  it('counts the pictures as _getmp does', () => {
    expect(mpImageCount(new Uint8Array(TWO))).toBe(2);
    // zero pictures: the entries are not read, so a SHORT MPEntry passes; a count-0 tag is not stored at all
    const short = { ...entriesTag([0, 0], 3), count: 1 };
    expect(mpImageCount(new Uint8Array(mpIndex([quantTag(0), short])))).toBe(0);
    expect(mpImageCount(new Uint8Array(mpIndex([quantTag(0), entriesTag([], 3)])))).toBeNull();
    expect(mpImageCount(new Uint8Array(mpIndex([quantTag(5), entriesTag(mpEntries(5))])))).toBe(5);
  });
});

describe('the scorer on an MPO', () => {
  const base = async (space: 'srgb' | 'b-w' | 'cmyk'): Promise<Uint8Array> => {
    const noise = new Uint8Array(96 * 64 * 3).map((_, i) => (i * 7919) % 251);
    let img = sharp(noise, { raw: { width: 96, height: 64, channels: 3 } });
    if (space !== 'srgb') img = img.toColourspace(space);
    return new Uint8Array(await img.jpeg({ quality: 85 }).toBuffer());
  };

  it('reads an RGB or gray MPO as format mpo, and a CMYK one as other (convert drops it)', async () => {
    const rgb = await base('srgb');
    expect((await sharpCodec.decode(rgb)).format).toBe('jpeg');
    expect((await sharpCodec.decode(withMpf(rgb))).format).toBe('mpo');
    expect((await sharpCodec.decode(withMpf(await base('b-w')))).format).toBe('mpo');
    expect((await sharpCodec.decode(withMpf(await base('cmyk')))).format).toBe('other');
  });

  it('skips both JPEG tests and scores a missing EXIF block 0.9', async () => {
    const mpo = withMpf(await base('srgb'));
    const result = await computeHeuristicScore(mpo, { codec: sharpCodec });
    const tests = Object.fromEntries(result.tests.map((t) => [t.key, t]));
    expect(tests.jpeg_artifacts?.skipped).toBe(true);
    expect(tests.jpeg_double_compression?.skipped).toBe(true);
    expect(tests.exif_presence?.score).toBe(0.9);
  });
});
