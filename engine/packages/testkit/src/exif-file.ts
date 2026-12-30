// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Puts an EXIF block into a test's own JPEG or PNG, so an upload that carries one can be built.
import { crc32 } from 'node:zlib';

const HEADER = Buffer.from('Exif\0\0', 'latin1');

/** `block` (with its `Exif\0\0` header) as an APP1 segment right after the start of the image. */
export function jpegWithExif(jpeg: Uint8Array, block: Uint8Array): Buffer {
  const head = Buffer.from([0xff, 0xe1, (block.length + 2) >> 8, (block.length + 2) & 0xff]);
  return Buffer.concat([jpeg.subarray(0, 2), head, block, jpeg.subarray(2)]);
}

/** `block` as an eXIf chunk (without the header) right after the PNG's first chunk, `IHDR`. */
export function pngWithExif(png: Uint8Array, block: Uint8Array): Buffer {
  const header = block.length >= HEADER.length && HEADER.equals(block.subarray(0, HEADER.length));
  const tiff = header ? block.subarray(HEADER.length) : block;
  const chunk = Buffer.alloc(12 + tiff.length);
  chunk.writeUInt32BE(tiff.length, 0);
  chunk.write('eXIf', 4, 'latin1');
  chunk.set(tiff, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + tiff.length)), 8 + tiff.length);
  const at = 8 + 12 + Buffer.from(png.buffer, png.byteOffset + 8, 4).readUInt32BE(0);
  return Buffer.concat([png.subarray(0, at), chunk, png.subarray(at)]);
}

/** An entry's value: (type, count, payload); an `Offset` is written as given. */
export type Value = readonly [number, number, Uint8Array | { offset: number }];
export type Entry = readonly [number, Value | 'exif' | 'gps'];

export const ARTIST = 315;
export const ORIENTATION = 274;
export const XRESOLUTION = 282;
export const MAKE = 271;
export const USER_COMMENT = 37510;
export const MAKER_NOTE = 37500;

const le16 = (...v: number[]) => {
  const b = Buffer.alloc(2 * v.length);
  v.forEach((x, i) => b.writeUInt16LE(x, 2 * i));
  return new Uint8Array(b);
};
export const ascii = (text: string | Uint8Array): Value => {
  const data = typeof text === 'string' ? Buffer.from(text, 'latin1') : Buffer.from(text);
  return [2, data.length + 1, new Uint8Array(Buffer.concat([data, Buffer.of(0)]))];
};
export const short = (...v: number[]): Value => [3, v.length, le16(...v)];
export const long = (...v: number[]): Value => {
  const b = Buffer.alloc(4 * v.length);
  v.forEach((x, i) => b.writeUInt32LE(x, 4 * i));
  return [4, v.length, new Uint8Array(b)];
};
export const rational = (...pairs: [number, number][]): Value => {
  const b = Buffer.alloc(8 * pairs.length);
  pairs.forEach(([n, d], i) => {
    b.writeUInt32LE(n, 8 * i);
    b.writeUInt32LE(d, 8 * i + 4);
  });
  return [5, pairs.length, new Uint8Array(b)];
};
export const undefinedValue = (data: Uint8Array | string): Value => {
  const d = typeof data === 'string' ? Buffer.from(data, 'latin1') : data;
  return [7, d.length, new Uint8Array(d)];
};
export const offset = (type: number, count: number, at: number): Value => [
  type,
  count,
  { offset: at },
];

/**
 * `build`: a little-endian TIFF structure: the header, the 0th IFD at 8, then the Exif, GPS and 1st IFDs, then the
 * values longer than four bytes. The Exif and GPS pointers are added when those IFDs are given.
 */
export function build(
  zeroth: readonly Entry[],
  options: {
    exif?: readonly Entry[];
    gps?: readonly Entry[];
    first?: readonly Entry[];
    padTo?: number;
    pointerType?: number;
  } = {},
): Uint8Array {
  const z: Entry[] = [...zeroth];
  if (options.exif) z.push([34665, 'exif']);
  if (options.gps) z.push([34853, 'gps']);
  const groups: [string, readonly Entry[]][] = [['0th', z]];
  if (options.exif) groups.push(['exif', options.exif]);
  if (options.gps) groups.push(['gps', options.gps]);
  if (options.first) groups.push(['1st', options.first]);
  const offsets = new Map<string, number>();
  let at = 8;
  for (const [name, entries] of groups) {
    offsets.set(name, at);
    at += 2 + 12 * entries.length + 4;
  }
  const dataStart = at;
  const data: Buffer[] = [];
  let dataLength = 0;
  const out: Buffer[] = [Buffer.from([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0])];
  for (const [name, entries] of groups) {
    const ifd = Buffer.alloc(2 + 12 * entries.length + 4);
    ifd.writeUInt16LE(entries.length, 0);
    entries.forEach(([tag, value], i) => {
      const p = 2 + 12 * i;
      ifd.writeUInt16LE(tag, p);
      if (typeof value === 'string') {
        ifd.writeUInt16LE(options.pointerType ?? 4, p + 2);
        ifd.writeUInt32LE(1, p + 4);
        ifd.writeUInt32LE(offsets.get(value)!, p + 8);
        return;
      }
      const [kind, count, payload] = value;
      ifd.writeUInt16LE(kind, p + 2);
      ifd.writeUInt32LE(count, p + 4);
      if (!(payload instanceof Uint8Array)) ifd.writeUInt32LE(payload.offset, p + 8);
      else if (payload.length <= 4) ifd.set(payload, p + 8);
      else {
        ifd.writeUInt32LE(dataStart + dataLength, p + 8);
        const padded = Buffer.concat([payload, Buffer.alloc(payload.length % 2)]);
        data.push(padded);
        dataLength += padded.length;
      }
    });
    const next = name === '0th' && offsets.has('1st') ? offsets.get('1st')! : 0;
    ifd.writeUInt32LE(next, 2 + 12 * entries.length);
    out.push(ifd);
  }
  let block = Buffer.concat([...out, ...data]);
  if (options.padTo !== undefined) {
    if (block.length > options.padTo) throw new Error('padTo too small');
    block = Buffer.concat([block, Buffer.alloc(options.padTo - block.length)]);
  }
  return new Uint8Array(block);
}
