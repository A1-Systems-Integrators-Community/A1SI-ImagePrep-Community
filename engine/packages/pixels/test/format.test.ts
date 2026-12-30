// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  StepError,
  convertFormat,
  encodeToTargetSize,
  insertIccIntoJpeg,
  taggedTiff,
  profileBytes,
  decode,
  withDensity,
} from '../src/index.js';
import { fixture, pattern, sample } from './helpers.js';

const noise = (w: number, h: number) => {
  const r = pattern(w, h);
  const d = r.data as Uint8Array;
  let s = 12345;
  for (let i = 0; i < d.length; i++) {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    d[i] = (d[i]! + (s >>> 24)) & 255;
  }
  return r;
};

describe('convertFormat', () => {
  it('encodes each format and names its content type', async () => {
    const r = pattern(64, 48);
    for (const [fmt, type] of [
      ['jpeg', 'image/jpeg'],
      ['jpg', 'image/jpeg'],
      ['png', 'image/png'],
      ['webp', 'image/webp'],
      ['avif', 'image/avif'],
      ['tiff', 'image/tiff'],
    ] as const) {
      const out = await convertFormat(r, { format: fmt, quality: 80 });
      expect(out.contentType).toBe(type);
      const meta = await sharp(Buffer.from(out.bytes)).metadata();
      expect([meta.width, meta.height]).toEqual([64, 48]);
    }
  });

  it('refuses an unsupported format with its message', async () => {
    await expect(convertFormat(pattern(4, 4), { format: 'bmp' })).rejects.toThrow(
      new StepError("Unsupported format 'bmp'. Supported: ['jpeg', 'jpg', 'png', 'webp', 'avif']"),
    );
  });

  it('drops the alpha for JPEG and keeps it for PNG and WebP', async () => {
    const r = pattern(32, 32, 4);
    expect(
      (await sharp(Buffer.from((await convertFormat(r, { format: 'jpeg' })).bytes)).metadata())
        .hasAlpha,
    ).toBe(false);
    for (const fmt of ['png', 'webp']) {
      const meta = await sharp(
        Buffer.from((await convertFormat(r, { format: fmt })).bytes),
      ).metadata();
      expect(meta.hasAlpha).toBe(true);
    }
  });

  it('chooses 4:4:4 from quality 95 and clamps the quality', async () => {
    const r = noise(64, 64);
    const hi = await convertFormat(r, { format: 'jpeg', quality: 96 });
    const lo = await convertFormat(r, { format: 'jpeg', quality: 90 });
    expect(hi.bytes.length).toBeGreaterThan(lo.bytes.length);
    expect((await convertFormat(r, { format: 'jpeg', quality: 500 })).bytes.length).toBeGreaterThan(
      0,
    );
    expect((await convertFormat(r, { format: 'jpeg', quality: -5 })).bytes.length).toBeGreaterThan(
      0,
    );
  });

  it('writes the DPI', async () => {
    const out = await convertFormat(pattern(16, 16), { format: 'png', dpi: 300 });
    expect((await sharp(Buffer.from(out.bytes)).metadata()).density).toBe(300);
  });

  it('writes exactly one pHYs for a DPI and none without one (read by chunk, not by sharp)', async () => {
    // libvips writes its own pHYs (1000 pixels per meter), so a second one would shadow the value in a reader that
    // takes the last; sharp's metadata takes the first and would not show it
    const physOf = (png: Uint8Array) => {
      const b = Buffer.from(png);
      const found: number[] = [];
      let order = '';
      for (let at = 8; at + 12 <= b.length; at += 12 + b.readUInt32BE(at)) {
        const type = b.toString('latin1', at + 4, at + 8);
        order += `${type} `;
        if (type === 'pHYs') found.push(b.readUInt32BE(at + 8), b[at + 16]!);
      }
      return { found, order };
    };
    const none = physOf((await convertFormat(pattern(16, 16), { format: 'png' })).bytes);
    expect(none.found).toEqual([]);
    for (const dpi of [72, 150, 300]) {
      const out = physOf((await convertFormat(pattern(16, 16), { format: 'png', dpi })).bytes);
      expect(out.found).toEqual([Math.trunc(dpi / 0.0254 + 0.5), 1]); // one chunk, in pixels per meter
      expect(out.order.startsWith('IHDR pHYs ')).toBe(true);
      expect(out.order.endsWith('IDAT IEND ')).toBe(true);
    }
    // a profile and an EXIF block in the same file leave the one chunk
    const tagged = physOf(
      (
        await convertFormat(pattern(16, 16), {
          format: 'png',
          dpi: 300,
          icc: profileBytes('display_p3'),
        })
      ).bytes,
    );
    expect(tagged.found).toEqual([11811, 1]);
    // the JPEG: a JFIF density and no second one; without a DPI the encoder writes no JFIF at all
    const jfifOf = (jpeg: Uint8Array) => {
      const b = Buffer.from(jpeg);
      const segments: number[] = [];
      for (let at = 2; b[at] === 0xff && b[at + 1] !== 0xda; at += 2 + b.readUInt16BE(at + 2)) {
        if (b[at + 1] === 0xe0 && b.toString('latin1', at + 4, at + 8) === 'JFIF')
          segments.push(b.readUInt8(at + 11), b.readUInt16BE(at + 12), b.readUInt16BE(at + 14));
      }
      return segments;
    };
    expect(
      jfifOf((await convertFormat(pattern(16, 16), { format: 'jpeg', dpi: 200 })).bytes),
    ).toEqual([1, 200, 200]);
    expect(jfifOf((await convertFormat(pattern(16, 16), { format: 'jpeg' })).bytes)).toEqual([]);
  });

  it('writes the DPI as a JFIF density or a pHYs chunk, and nothing else', async () => {
    for (const format of ['jpeg', 'png']) {
      const meta = await sharp(
        Buffer.from((await convertFormat(pattern(16, 16), { format, dpi: 150 })).bytes),
      ).metadata();
      expect(meta.density).toBe(150);
      // libvips' own density option would add an EXIF block and an sRGB profile
      expect(meta.exif).toBeUndefined();
      expect(meta.icc).toBeUndefined();
    }
    for (const format of ['webp', 'avif']) {
      const meta = await sharp(
        Buffer.from((await convertFormat(pattern(16, 16), { format, dpi: 150 })).bytes),
      ).metadata();
      expect([meta.exif, meta.icc]).toEqual([undefined, undefined]);
    }
    // a JPEG with no JFIF segment gets one; another format is left as it is
    const jpeg = Buffer.from((await convertFormat(pattern(16, 16), { format: 'jpeg' })).bytes);
    const noJfif = Buffer.concat([
      jpeg.subarray(0, 2),
      jpeg.subarray(2 + 2 + jpeg.readUInt16BE(4)),
    ]);
    expect(noJfif.toString('latin1', 2, 4)).not.toBe('\xff\xe0');
    const dense = Buffer.from(withDensity(noJfif, 'jpeg', 96));
    expect(dense.toString('latin1', 6, 10)).toBe('JFIF');
    expect(dense.readUInt16BE(14)).toBe(96); // after SOI and the segment header, units and version
    const webp = new Uint8Array([1, 2, 3]);
    expect(withDensity(webp, 'webp', 96)).toBe(webp);
  });

  it('passes the encoded bytes through an edit', async () => {
    let seen = 0;
    const out = await convertFormat(pattern(16, 16), {
      format: 'jpeg',
      edit: (bytes) => {
        seen = bytes.length;
        return Uint8Array.from([...bytes, 0]);
      },
    });
    expect(out.bytes.length).toBe(seen + 1);
  });

  it('tags a wide-gamut output with its profile in every format, without changing the samples', async () => {
    const p3 = profileBytes('display_p3')!;
    const r = pattern(32, 32);
    for (const fmt of ['jpeg', 'png', 'webp', 'avif', 'tiff']) {
      const out = await convertFormat(r, { format: fmt, quality: 100, icc: p3 });
      const meta = await sharp(Buffer.from(out.bytes)).metadata();
      expect(meta.icc?.length, fmt).toBe(p3.length);
    }
    // the values written are the raster's own: decoding the PNG without applying its profile gives them back
    const png = await convertFormat(r, { format: 'png', icc: p3 });
    const back = await sharp(Buffer.from(png.bytes)).keepIccProfile().raw().toBuffer();
    expect(Array.from(back.subarray(0, 3))).toEqual(sample(r, 0, 0));
    expect((await decode(png.bytes, 'display_p3')).change).toBeNull();
  });
});

describe('encodeToTargetSize', () => {
  it('returns the first encode when it already fits, at the highest quality', async () => {
    const r = pattern(64, 64);
    const out = await encodeToTargetSize(r, {
      format: 'jpeg',
      targetBytes: 1_000_000,
      maxQuality: 85,
    });
    expect(out.qualityUsed).toBe(85);
  });

  it('searches the highest quality that fits', async () => {
    const r = noise(160, 120);
    const big = await convertFormat(r, { format: 'jpeg', quality: 95 });
    const target = Math.floor(big.bytes.length * 0.4);
    const out = await encodeToTargetSize(r, {
      format: 'jpeg',
      targetBytes: target,
      maxQuality: 95,
    });
    expect(out.bytes.length).toBeLessThanOrEqual(target);
    expect(out.qualityUsed).toBeLessThan(95);
    const next = await convertFormat(r, { format: 'jpeg', quality: out.qualityUsed + 1 });
    expect(next.bytes.length).toBeGreaterThan(target);
  });

  it('returns the lowest quality when nothing fits, and ignores a target for PNG', async () => {
    const r = noise(160, 120);
    const out = await encodeToTargetSize(r, {
      format: 'webp',
      targetBytes: 10,
      maxQuality: 90,
      minQuality: 30,
    });
    expect(out.qualityUsed).toBe(30);
    expect(out.bytes.length).toBeGreaterThan(10);
    const png = await encodeToTargetSize(r, { format: 'png', targetBytes: 10, maxQuality: 90 });
    expect(png.qualityUsed).toBe(90);
    expect(png.contentType).toBe('image/png');
  });
});

describe('profile splices', () => {
  it('put an APP2 segment after the JFIF and EXIF headers of a JPEG', () => {
    const jpeg = fixture('exif_minimal.jpg');
    const icc = new Uint8Array(100).fill(1);
    const out = insertIccIntoJpeg(jpeg, icc);
    expect(out.length).toBe(jpeg.length + 4 + 14 + 100);
    expect(Buffer.from(out).includes(Buffer.from('ICC_PROFILE\0\x01\x01', 'latin1'))).toBe(true);
    expect(() => insertIccIntoJpeg(Uint8Array.from([1, 2, 3]), icc)).toThrow('not a JPEG');
    expect(() => insertIccIntoJpeg(jpeg, new Uint8Array(70000))).toThrow(
      /doesn't fit one APP2 segment/,
    );
  });

  it.each([3, 4] as const)(
    'tag %i-channel pixels in a TIFF libvips reads back as they are',
    async (channels) => {
      // an odd-sized profile: the value after it must still start on an even offset
      const icc = profileBytes('adobe_rgb')!;
      const rgb = noise(37, 21);
      const data = channels === 3 ? (rgb.data as Uint8Array) : new Uint8Array(37 * 21 * 4);
      if (channels === 4)
        for (let i = 0; i < data.length; i++) data[i] = i % 4 === 3 ? i % 251 : (i * 7) % 256;
      const tiff = taggedTiff({ ...rgb, channels, data }, icc);
      const meta = await sharp(tiff).metadata();
      expect([meta.format, meta.width, meta.height, meta.channels]).toEqual([
        'tiff',
        37,
        21,
        channels,
      ]);
      expect(Buffer.from(meta.icc!).equals(Buffer.from(icc))).toBe(true);
      const back = await sharp(tiff).keepIccProfile().raw().toBuffer();
      expect(back.equals(Buffer.from(data))).toBe(true);
    },
  );
});
