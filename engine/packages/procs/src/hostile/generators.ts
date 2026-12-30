// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The hostile files, generated: no binary file is committed. Every generator writes bytes a few bytes to a few
 * hundred kilobytes long that claim, or expand to, something far larger.
 */
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

function crc32(bytes: Uint8Array): number {
  let crc = ~0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** An 8-bit gray PNG header claiming `width` x `height`, with `idat` as the compressed data (default: none). */
export function pngClaiming(width: number, height: number, idat: Buffer = Buffer.alloc(0)): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // gray
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * A decompression bomb: a real PNG that inflates to about `width * height` bytes (all zero), and is a few hundred
 * kilobytes long. The generator holds the zeroed image once, for a moment.
 */
export function pngBomb(width: number, height: number): Buffer {
  return pngClaiming(width, height, deflateSync(Buffer.alloc((width + 1) * height), { level: 9 }));
}

/** A little-endian TIFF with one IFD at offset 8: its size tags, and nothing else. */
export function tiffClaiming(width: number, height: number): Buffer {
  const out = Buffer.alloc(8 + 2 + 2 * 12 + 4);
  out.write('II', 0, 'latin1');
  out.writeUInt16LE(42, 2);
  out.writeUInt32LE(8, 4);
  out.writeUInt16LE(2, 8);
  const tag = (at: number, id: number, value: number) => {
    out.writeUInt16LE(id, at);
    out.writeUInt16LE(4, at + 2); // LONG
    out.writeUInt32LE(1, at + 4);
    out.writeUInt32LE(value, at + 8);
  };
  tag(10, 256, width);
  tag(22, 257, height);
  return out;
}

/** A TIFF whose first IFD follows `padding` bytes of strip data (libtiff and Photoshop write it that way). */
export function tiffIfdAfter(width: number, height: number, padding: number): Buffer {
  const small = tiffClaiming(width, height);
  const head = Buffer.alloc(8);
  small.copy(head, 0, 0, 8);
  head.writeUInt32LE(8 + padding, 4);
  return Buffer.concat([head, Buffer.alloc(padding), small.subarray(8)]);
}

/** A TIFF cut off inside its IFD: the header promises entries that are not there. */
export function truncatedTiff(): Buffer {
  return tiffClaiming(4000, 3000).subarray(0, 20);
}

/** A time bomb for the naive decoder fixture: `SPIN <ms>`. */
export function timeBomb(ms: number): Buffer {
  return Buffer.from(`SPIN ${ms}\n`);
}

function box(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
}

/** An AVIF header: `ftyp avif`, then `meta` > `iprp` > `ipco` > `ispe` with the claimed size. */
export function avifClaiming(width: number, height: number): Buffer {
  const ispe = Buffer.alloc(12);
  ispe.writeUInt32BE(width, 4);
  ispe.writeUInt32BE(height, 8);
  const meta = box('meta', Buffer.alloc(4), box('iprp', box('ipco', box('ispe', ispe))));
  return Buffer.concat([box('ftyp', Buffer.from('avif\0\0\0\0avifmif1')), meta]);
}

export function write(file: string, bytes: Buffer): string {
  writeFileSync(file, bytes);
  return file;
}
