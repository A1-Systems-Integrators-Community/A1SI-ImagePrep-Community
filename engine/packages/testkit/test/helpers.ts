// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Image builders shared by the testkit's tests: rasters, PNG and JPEG files, and EXIF/ICC containers made by hand.
import jpeg from 'jpeg-js';
import { deflateSync } from 'node:zlib';
import { encodePng, type Raster } from '../src/index.js';

export function raster(
  width: number,
  height: number,
  pixel: (x: number, y: number) => [number, number, number, number],
): Raster {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4);
  }
  return { width, height, data };
}

export const gradient = (w = 16, h = 12) =>
  raster(w, h, (x, y) => [
    (x * 255) / Math.max(1, w - 1),
    (y * 255) / Math.max(1, h - 1),
    (x + y) % 256,
    255,
  ]);

export const png = (r: Raster) => encodePng(r);

export function jpegBytes(r: Raster, quality = 90): Uint8Array {
  return new Uint8Array(
    jpeg.encode({ width: r.width, height: r.height, data: Buffer.from(r.data) }, quality).data,
  );
}

/** A little-endian TIFF block with the tags: Make (ASCII), Orientation (SHORT), an Exif IFD with ExposureTime (RATIONAL). */
export function tiff(make = 'Canon', orientation = 6): Buffer {
  const b = Buffer.alloc(200);
  b.write('II', 0, 'ascii');
  b.writeUInt16LE(42, 2);
  b.writeUInt32LE(8, 4);
  // IFD0 at 8: 3 entries
  b.writeUInt16LE(3, 8);
  const entry = (at: number, tag: number, type: number, count: number, value: number) => {
    b.writeUInt16LE(tag, at);
    b.writeUInt16LE(type, at + 2);
    b.writeUInt32LE(count, at + 4);
    b.writeUInt32LE(value, at + 8);
  };
  entry(10, 0x010f, 2, make.length + 1, 100);
  entry(22, 0x0112, 3, 1, orientation);
  entry(34, 0x8769, 4, 1, 120);
  b.writeUInt32LE(0, 46);
  b.write(`${make}\0`, 100, 'ascii');
  // Exif IFD at 120: 1 entry, ExposureTime 1/250 at 140
  b.writeUInt16LE(1, 120);
  entry(122, 0x829a, 5, 1, 140);
  b.writeUInt32LE(0, 134);
  b.writeUInt32LE(1, 140);
  b.writeUInt32LE(250, 144);
  return b.subarray(0, 150);
}

function jpegSegment(marker: number, body: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

/** A real JPEG with an EXIF APP1 and a two-part ICC profile spliced in after SOI. */
export function jpegWithMetadata(r: Raster, exif: Buffer | null, icc: Buffer | null): Uint8Array {
  const base = Buffer.from(jpegBytes(r));
  const parts: Buffer[] = [];
  if (exif) parts.push(jpegSegment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'ascii'), exif])));
  if (icc) {
    const half = Math.ceil(icc.length / 2);
    [icc.subarray(half), icc.subarray(0, half)].forEach((chunk, i) => {
      const seq = i === 0 ? 2 : 1;
      parts.push(
        jpegSegment(
          0xe2,
          Buffer.concat([Buffer.from('ICC_PROFILE\0', 'ascii'), Buffer.from([seq, 2]), chunk]),
        ),
      );
    });
  }
  return Buffer.concat([base.subarray(0, 2), ...parts, base.subarray(2)]);
}

function pngChunk(type: string, body: Buffer): Buffer {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 'ascii');
  body.copy(out, 8);
  return out; // the CRC is not read by the metadata reader
}

/** A PNG with an iCCP and an eXIf chunk placed before IDAT. */
export function pngWithMetadata(r: Raster, exif: Buffer | null, icc: Buffer | null): Uint8Array {
  const base = Buffer.from(png(r));
  const ihdrEnd = 8 + 25;
  const extra: Buffer[] = [];
  if (icc)
    extra.push(pngChunk('iCCP', Buffer.concat([Buffer.from('p\0\0', 'ascii'), deflateSync(icc)])));
  if (exif) extra.push(pngChunk('eXIf', exif));
  return Buffer.concat([base.subarray(0, ihdrEnd), ...extra, base.subarray(ihdrEnd)]);
}

function riffChunk(type: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(type, 0, 'ascii');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, body.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}

export function webp(
  kind: 'vp8x' | 'vp8l' | 'vp8',
  width: number,
  height: number,
  extra: Buffer[] = [],
): Uint8Array {
  let first: Buffer;
  if (kind === 'vp8x') {
    const body = Buffer.alloc(10);
    body.writeUIntLE(width - 1, 4, 3);
    body.writeUIntLE(height - 1, 7, 3);
    first = riffChunk('VP8X', body);
  } else if (kind === 'vp8l') {
    const body = Buffer.alloc(5);
    body[0] = 0x2f;
    body.writeUInt32LE((width - 1) | ((height - 1) << 14), 1);
    first = riffChunk('VP8L', body);
  } else {
    const body = Buffer.alloc(10);
    body.writeUInt16LE(width, 6);
    body.writeUInt16LE(height, 8);
    first = riffChunk('VP8 ', body);
  }
  const chunks = Buffer.concat([Buffer.from('WEBP', 'ascii'), first, ...extra]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(chunks.length, 4);
  return Buffer.concat([head, chunks]);
}

export { riffChunk };
