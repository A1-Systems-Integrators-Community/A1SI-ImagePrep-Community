// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Untrusted EXIF is hostile: each walk has a bound on IFD count, depth, offsets and sizes, and finishes in bounded
// time whatever the file claims. Each case is a file built to break one bound.
import { withinBudget } from '@imageprep/testkit';
import { deflateSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import {
  MAX_ENTRIES,
  ExifTooLarge,
  avifExif,
  exifBlock,
  fileExif,
  jpegMetadata,
  pngMetadata,
  readExif,
  sourceOrientation,
  storedExif,
  webpMetadata,
} from '../src/index.js';
import { MAX_BOXES, MAX_EXTENTS, MAX_ITEMS } from '../src/avif.js';
import {
  BUDGET_MS,
  MAKE,
  ORIENTATION,
  ascii,
  b64,
  build,
  golden,
  long,
  offset,
  short,
} from './helpers.js';

// Best of three: a stall (GC, a starved runner) slows one run, a quadratic reader slows all of them.
const fast = <T>(fn: () => T, ms = BUDGET_MS): T => withinBudget(fn, ms);

describe('the TIFF structure', () => {
  it('reads an IFD whose pointers form a loop once', () => {
    // 0th -> Exif -> back at 0th; the 0th's next IFD is itself
    const block = Buffer.from(
      build([
        [MAKE, ascii('Cam')],
        [34665, long(8)],
        [34853, long(8)],
      ]),
    );
    block.writeUInt32LE(8, 8 + 2 + 3 * 12);
    const read = readExif(block);
    expect(read.valid).toBe(true);
    expect(Object.keys(read.ifds)).toEqual(['0th']);
  });

  it('refuses an IFD of 65,535 entries without reading them', () => {
    const block = Buffer.alloc(16);
    block.write('II*\0', 0, 'latin1');
    block.writeUInt32LE(8, 4);
    block.writeUInt16LE(0xffff, 8);
    expect(fast(() => readExif(block)).valid).toBe(false);
    expect(MAX_ENTRIES).toBe(1024);
  });

  it('never follows offsets or counts past the end', () => {
    const cases = [
      build([[MAKE, offset(2, 9, 0xffffffff)]]),
      build([[MAKE, offset(5, 0xffffffff, 8)]]),
      build([[MAKE, offset(7, 0xffffffff, 8)]]),
      build([
        [MAKE, ascii('Cam')],
        [34665, long(0xfffffff0)],
      ]),
    ];
    for (const block of cases) expect(() => storedExif(readExif(block))).not.toThrow();
    const pointer = Buffer.from('II*\0\xff\xff\xff\xff', 'latin1');
    expect(readExif(pointer).valid).toBe(false);
  });

  it('reads only the 0th, Exif, GPS and 1st IFDs: a chain of next IFDs is never walked', () => {
    // 1,000 IFDs chained through their next offsets: only the first two are read
    const ifds = 1000;
    const block = Buffer.alloc(8 + ifds * 18);
    block.write('II*\0', 0, 'latin1');
    block.writeUInt32LE(8, 4);
    for (let i = 0; i < ifds; i++) {
      const at = 8 + i * 18;
      block.writeUInt16LE(1, at);
      block.writeUInt16LE(ORIENTATION, at + 2);
      block.writeUInt16LE(3, at + 4);
      block.writeUInt32LE(1, at + 6);
      block.writeUInt16LE(6, at + 10);
      block.writeUInt32LE(i + 1 < ifds ? at + 18 : 0, at + 14);
    }
    expect(Object.keys(fast(() => readExif(block)).ifds)).toEqual(['0th', '1st']);
  });

  it('caps the orientation walk at one IFD read in place', () => {
    const block = build(Array.from({ length: 1024 }, () => [MAKE, short(1)] as const));
    const jpegBase = b64(
      golden<{ id: string; file: string }[]>('files.json').find((c) => c.id === 'jpeg-xmp-only')!
        .file,
    );
    const app1 = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), block]);
    const head = Buffer.from([0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 0xff]);
    const jpeg = Buffer.concat([jpegBase.subarray(0, 2), head, app1, jpegBase.subarray(2)]);
    expect(fast(() => sourceOrientation(jpeg))).toBe(6); // the base's XMP, since the EXIF has no Orientation
  });
});

describe('the containers', () => {
  const SOI = Buffer.from([0xff, 0xd8]);

  it('walks a JPEG of a million empty segments in bounded time', () => {
    const jpeg = Buffer.concat([
      SOI,
      Buffer.alloc(4 * 1_000_000, Buffer.from([0xff, 0xef, 0, 2])),
      Buffer.from([0xff, 0xd9]),
    ]);
    expect(fast(() => jpegMetadata(jpeg), 5 * BUDGET_MS)).toEqual({ exif: null, xmp: null });
  });

  it('stops at a JPEG segment that runs past the end', () => {
    const jpeg = Buffer.concat([
      SOI,
      Buffer.from([0xff, 0xe1, 0xff, 0xff]),
      Buffer.from('Exif\0\0', 'latin1'),
    ]);
    expect(jpegMetadata(jpeg).exif).toBeNull();
    expect(jpegMetadata(Buffer.concat([SOI, Buffer.from([0xff, 0xe1, 0, 1])])).exif).toBeNull();
    expect(
      jpegMetadata(Buffer.concat([SOI, Buffer.from([0xff, 0x02, 0, 4, 0, 0])])).exif,
    ).toBeNull();
  });

  it('stops at a PNG chunk that claims 4 GB', () => {
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from([0xff, 0xff, 0xff, 0xff]),
      Buffer.from('eXIf', 'latin1'),
      Buffer.alloc(100),
    ]);
    expect(pngMetadata(png, true).exif).toBeNull();
    expect(pngMetadata(Buffer.from('not a png')).exif).toBeNull();
  });

  it('allocates nothing per chunk walking a PNG of 12-byte chunks (counted, not timed)', () => {
    // 300,000 empty chunks of an unknown type: the walk must not build a string or a buffer for each
    const chunk = Buffer.alloc(12);
    chunk.write('prVt', 4, 'latin1');
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      ...Array.from({ length: 300_000 }, () => chunk),
    ]);
    const from = vi.spyOn(Buffer, 'from');
    const toString = vi.spyOn(Buffer.prototype, 'toString');
    try {
      expect(pngMetadata(png, true).exif).toBeNull();
      // a constant: the walk's own few (none per chunk); 300,000 chunks would be 300,000 or more
      expect(from.mock.calls.length + toString.mock.calls.length).toBeLessThan(10);
    } finally {
      from.mockRestore();
      toString.mockRestore();
    }
  });

  it('inflates no PNG text chunk past 1 MiB', () => {
    const bomb = (type: string, body: Buffer) => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(body.length, 0);
      head.write(type, 4, 'latin1');
      return Buffer.concat([head, body, Buffer.alloc(4)]);
    };
    const zeros = deflateSync(Buffer.alloc(64 * 1024 * 1024));
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ztxt = Buffer.concat([
      sig,
      bomb('zTXt', Buffer.concat([Buffer.from('Raw profile type exif\0\0', 'latin1'), zeros])),
    ]);
    const itxt = Buffer.concat([
      sig,
      bomb(
        'iTXt',
        Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\x01\x00\0\0', 'latin1'), zeros]),
      ),
    ]);
    expect(fast(() => pngMetadata(ztxt, true), 5 * BUDGET_MS).rawProfile).toBeNull();
    expect(fast(() => pngMetadata(itxt, true), 5 * BUDGET_MS).xmp).toBeNull();
  });

  it('stops at a WebP chunk past the RIFF size', () => {
    const webp = Buffer.alloc(40);
    webp.write('RIFF', 0, 'latin1');
    webp.writeUInt32LE(32, 4);
    webp.write('WEBPVP8X', 8, 'latin1');
    webp.writeUInt32LE(10, 16);
    webp[20] = 0x08;
    webp.write('EXIF', 30, 'latin1');
    webp.writeUInt32LE(0xffffff00, 34);
    expect(webpMetadata(webp).exif).toBeNull();
  });

  const ftyp = () => {
    const b = Buffer.alloc(16);
    b.writeUInt32BE(16, 0);
    b.write('ftypavif', 4, 'latin1');
    return b;
  };
  const box = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(8 + body.length, 0);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, body]);
  };

  it(`refuses an AVIF of more than ${MAX_BOXES} boxes`, () => {
    const many = Buffer.concat(
      Array.from({ length: MAX_BOXES + 10 }, () => box('free', Buffer.alloc(0))),
    );
    expect(fast(() => avifExif(Buffer.concat([ftyp(), many])))).toBeNull();
  });

  it(`refuses an iloc of more than ${MAX_ITEMS} items or ${MAX_EXTENTS} extents`, () => {
    const iloc = (count: number, extents: number) => {
      const body = Buffer.alloc(4 + 2 + 2 + 2);
      body.writeUInt16BE(0x4400, 4);
      body.writeUInt16BE(count, 6);
      const item = Buffer.alloc(2 + 2 + 2);
      item.writeUInt16BE(1, 0);
      item.writeUInt16BE(extents, 4);
      return box('iloc', Buffer.concat([body.subarray(0, 8), item, Buffer.alloc(8 * extents)]));
    };
    const meta = (child: Buffer) =>
      box(
        'meta',
        Buffer.concat([Buffer.alloc(4), box('pitm', Buffer.from([0, 0, 0, 0, 0, 1])), child]),
      );
    expect(avifExif(Buffer.concat([ftyp(), meta(iloc(MAX_ITEMS + 1, 1))]))).toBeNull();
    expect(avifExif(Buffer.concat([ftyp(), meta(iloc(1, MAX_EXTENTS + 1))]))).toBeNull();
  });

  it('refuses an AVIF box whose size runs past its parent', () => {
    const bad = box('meta', Buffer.alloc(4));
    bad.writeUInt32BE(0xffffff, 0);
    expect(avifExif(Buffer.concat([ftyp(), bad]))).toBeNull();
    const large = box('meta', Buffer.alloc(12));
    large.writeUInt32BE(1, 0); // a 64-bit size follows
    large.writeUInt32BE(0xffffffff, 8);
    expect(avifExif(Buffer.concat([ftyp(), large]))).toBeNull();
  });

  it('never throws on random bytes in any container', () => {
    let seed = 1650;
    const next = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 0xff;
    const files = golden<{ id: string; file: string | null }[]>('files.json').filter((c) => c.file);
    for (let n = 0; n < 400; n++) {
      const base = Buffer.from(b64(files[n % files.length]!.file!));
      for (let k = 0; k < 8; k++) base[(next() * 257 + next()) % base.length] = next();
      const cut = base.subarray(0, base.length - (next() % 32));
      fileExif(cut);
      sourceOrientation(cut);
      try {
        exifBlock(cut, 1024);
      } catch (error) {
        // the only refusal: the cap
        expect(error).toBeInstanceOf(ExifTooLarge);
      }
    }
  });
});

describe('PNG text in total', () => {
  const pngChunk = (type: string, body: Uint8Array) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, body, Buffer.alloc(4)]); // the walk reads no CRC
  };
  const mib = deflateSync(Buffer.alloc(1024 * 1024));
  const text = pngChunk('zTXt', Buffer.concat([Buffer.from('k\0\0', 'latin1'), mib]));
  const png = (before: number, after: number, chunk: Buffer = text) =>
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      ...Array<Buffer>(before).fill(chunk),
      pngChunk('eXIf', Buffer.from('MM')),
      ...Array<Buffer>(after).fill(chunk),
      pngChunk('IDAT', Buffer.alloc(1)),
    ]);

  it('reads up to 64 MiB of inflated text and stops there', () => {
    expect(pngMetadata(png(64, 136)).exif).not.toBeNull();
    // 200 chunks of 1 MiB before the eXIf: the walk ends at the 65th and never reaches it
    expect(pngMetadata(png(65, 135)).exif).toBeNull();
    expect(pngMetadata(png(200, 0)).exif).toBeNull();
  });

  const badSum = Buffer.from(mib);
  badSum[badSum.length - 1]! ^= 0xff;
  const over = deflateSync(Buffer.alloc(1024 * 1024 + 1));
  const itxt = (stream: Buffer) =>
    pngChunk('iTXt', Buffer.concat([Buffer.from('k\0\x01\x00\0\0', 'latin1'), stream]));
  it.each([
    ['a zTXt with a bad checksum', pngChunk('zTXt', Buffer.concat([Buffer.from('k\0\0'), badSum]))],
    ['an iTXt with a bad checksum', itxt(badSum)],
    ['an iTXt that inflates past 1 MiB', itxt(over)],
  ])('counts %s against the total', (_, chunk) => {
    expect(pngMetadata(png(64, 0, chunk)).exif).not.toBeNull();
    expect(pngMetadata(png(65, 0, chunk)).exif).toBeNull();
  });
});
