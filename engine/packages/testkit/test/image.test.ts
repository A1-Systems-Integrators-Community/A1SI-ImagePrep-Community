// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it } from 'vitest';
import {
  compareRasters,
  decodeImage,
  diffRaster,
  encodePng,
  parseTiff,
  readMetadata,
  registerDecoder,
  sniffFormat,
} from '../src/index.js';
import {
  gradient,
  jpegBytes,
  jpegWithMetadata,
  pngWithMetadata,
  raster,
  riffChunk,
  tiff,
  webp,
} from './helpers.js';

describe('formats and decoding', () => {
  it('sniffs by magic bytes', () => {
    const g = gradient();
    expect(sniffFormat(encodePng(g))).toBe('png');
    expect(sniffFormat(jpegBytes(g))).toBe('jpeg');
    expect(sniffFormat(webp('vp8x', 4, 4))).toBe('webp');
    expect(sniffFormat(Buffer.from([0x49, 0x49, 42, 0]))).toBe('tiff');
    expect(sniffFormat(Buffer.from([0x4d, 0x4d, 0, 42]))).toBe('tiff');
    expect(sniffFormat(Buffer.from('BM....'))).toBe('bmp');
    expect(sniffFormat(Buffer.from('hello'))).toBe('unknown');
  });

  it('round-trips a PNG exactly and a JPEG closely', () => {
    const g = gradient();
    expect(Buffer.from(decodeImage(encodePng(g)).data)).toEqual(Buffer.from(g.data));
    const j = decodeImage(jpegBytes(g, 95));
    expect([j.width, j.height]).toEqual([16, 12]);
    expect(compareRasters(g, j).meanAbs).toBeLessThan(8);
  });

  it('refuses a format with no decoder, and takes a registered one', () => {
    expect(() => decodeImage(webp('vp8x', 4, 4))).toThrow(/no decoder for webp/);
    registerDecoder('webp', () => gradient(4, 4));
    expect(decodeImage(webp('vp8x', 4, 4)).width).toBe(4);
  });
});

describe('metrics', () => {
  it('reports no difference for equal images', () => {
    const m = compareRasters(gradient(), gradient());
    expect(m).toEqual({ meanAbs: 0, maxAbs: 0, ssim: 1, differingPixels: 0 });
  });

  it('measures mean, peak, SSIM and the number of differing pixels', () => {
    const a = gradient(20, 20);
    const b = { ...a, data: new Uint8Array(a.data) };
    for (let i = 0; i < 5; i++)
      b.data[(i * 20 + 3) * 4] = Math.min(255, b.data[(i * 20 + 3) * 4]! + 40);
    const m = compareRasters(a, b);
    expect(m.differingPixels).toBe(5);
    expect(m.maxAbs).toBeGreaterThanOrEqual(1);
    expect(m.meanAbs).toBeGreaterThan(0);
    expect(m.ssim).toBeLessThan(1);
    expect(m.ssim).toBeGreaterThan(0.9);
  });

  it('scores structurally different images low', () => {
    const flat = raster(16, 16, () => [128, 128, 128, 255]);
    const noise = raster(16, 16, (x, y) => [
      (x * 97 + y * 31) % 256,
      (x * 13 + y * 71) % 256,
      (x * 5 + y * 3) % 256,
      255,
    ]);
    expect(compareRasters(flat, noise).ssim).toBeLessThan(0.3);
  });

  it('compares alpha only when one image is transparent, and handles windows larger than the image', () => {
    const opaque = raster(3, 3, () => [10, 20, 30, 255]);
    const clear = raster(3, 3, () => [10, 20, 30, 0]);
    expect(compareRasters(opaque, opaque).maxAbs).toBe(0);
    expect(compareRasters(opaque, clear).maxAbs).toBe(255);
    const one = raster(1, 1, () => [1, 2, 3, 255]);
    expect(compareRasters(one, one).ssim).toBe(1);
    expect(
      compareRasters(
        raster(0, 0, () => [0, 0, 0, 0]),
        raster(0, 0, () => [0, 0, 0, 0]),
      ),
    ).toMatchObject({ meanAbs: 0 });
    expect(
      compareRasters(
        raster(4, 6, () => [5, 5, 5, 255]),
        raster(4, 6, () => [5, 5, 5, 255]),
      ).ssim,
    ).toBe(1);
  });

  it('refuses different sizes', () => {
    expect(() => compareRasters(gradient(4, 4), gradient(5, 4))).toThrow(/sizes differ/);
  });

  it('draws the difference, amplified, and marks area outside the smaller image', () => {
    const a = raster(2, 1, () => [0, 0, 0, 255]);
    const b = raster(3, 1, (x) => [x === 0 ? 10 : 0, 0, 0, 255]);
    const d = diffRaster(a, b);
    expect(d.width).toBe(3);
    expect(Array.from(d.data.subarray(0, 4))).toEqual([80, 0, 0, 255]);
    expect(Array.from(d.data.subarray(8, 12))).toEqual([255, 255, 255, 255]);
  });
});

describe('metadata', () => {
  const g = gradient(8, 6);
  const icc = Buffer.from('ICC-PROFILE-BYTES-0123456789'.repeat(3));

  it('reads size, ICC (reassembled from parts) and EXIF from a JPEG', () => {
    const m = readMetadata(jpegWithMetadata(g, tiff('Canon', 6), icc));
    expect(m.format).toBe('jpeg');
    expect([m.width, m.height]).toEqual([8, 6]);
    expect(m.icc).toMatchObject({ size: icc.length });
    expect(m.exif).toEqual({ 'IFD0.0x010f': 'Canon', 'IFD0.0x0112': 6, 'Exif.0x829a': 1 / 250 });
    expect(readMetadata(jpegBytes(g))).toMatchObject({ icc: null, exif: null });
  });

  it('reads a PNG and tells two ICC profiles apart', () => {
    const a = readMetadata(pngWithMetadata(g, tiff('Nikon', 1), icc));
    const b = readMetadata(pngWithMetadata(g, null, Buffer.from('another profile')));
    expect(a.exif?.['IFD0.0x010f']).toBe('Nikon');
    expect([a.width, a.height]).toEqual([8, 6]);
    expect(a.icc?.sha256).not.toBe(b.icc?.sha256);
    expect(b.exif).toBeNull();
    expect(readMetadata(encodePng(g)).icc).toBeNull();
  });

  it('reads WebP sizes of the three kinds, ICC and EXIF', () => {
    const extra = [
      riffChunk('ICCP', icc),
      riffChunk('EXIF', Buffer.concat([Buffer.from('Exif\0\0'), tiff('Sony', 3)])),
    ];
    const x = readMetadata(webp('vp8x', 30, 20, extra));
    expect([x.width, x.height]).toEqual([30, 20]);
    expect(x.icc?.size).toBe(icc.length);
    expect(x.exif?.['IFD0.0x010f']).toBe('Sony');
    expect(readMetadata(webp('vp8l', 33, 17))).toMatchObject({ width: 33, height: 17 });
    expect(readMetadata(webp('vp8', 12, 9))).toMatchObject({ width: 12, height: 9 });
    expect(
      readMetadata(webp('vp8x', 4, 4, [riffChunk('EXIF', tiff('Bare', 1))])).exif?.['IFD0.0x010f'],
    ).toBe('Bare');
  });

  it('has no size for formats it does not read', () => {
    expect(readMetadata(Buffer.from('BM........'))).toMatchObject({
      format: 'bmp',
      width: null,
      exif: null,
    });
  });

  it('parses big-endian TIFF, bytes, longs, signed values, and survives garbage', () => {
    const b = Buffer.alloc(120);
    b.write('MM', 0, 'ascii');
    b.writeUInt16BE(42, 2);
    b.writeUInt32BE(8, 4);
    b.writeUInt16BE(5, 8);
    const entry = (
      i: number,
      tag: number,
      type: number,
      count: number,
      value: number,
      signed = false,
    ) => {
      const at = 10 + i * 12;
      b.writeUInt16BE(tag, at);
      b.writeUInt16BE(type, at + 2);
      b.writeUInt32BE(count, at + 4);
      if (signed) b.writeInt32BE(value, at + 8);
      else if (type === 3 && count === 1) b.writeUInt16BE(value, at + 8);
      else b.writeUInt32BE(value, at + 8);
    };
    entry(0, 0x0100, 4, 1, 4000);
    entry(1, 0x9204, 9, 1, -3, true);
    entry(2, 0x0101, 3, 2, 0x00010002);
    entry(3, 0xa000, 7, 4, 0x30323130);
    entry(4, 0x0102, 3, 200, 90); // 400 bytes: beyond the block, skipped
    const out = parseTiff(b);
    expect(out['IFD0.0x0100']).toBe(4000);
    expect(out['IFD0.0x9204']).toBe(-3);
    expect(out['IFD0.0xa000']).toBe('30323130');
    expect(out['IFD0.0x0102']).toBeUndefined();
    expect(parseTiff(Buffer.from('II'))).toEqual({});
    expect(
      parseTiff(Buffer.concat([Buffer.from('II*\0'), Buffer.from([255, 255, 255, 127])])),
    ).toEqual({});
  });
});
