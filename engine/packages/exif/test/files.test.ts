// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Files against the stored golden: an upload's `exif_data` (the container's block, the 256 KiB cap,
// the bounded read) and the source orientation the task turns, for the
// committed fixtures and generated files in every container.
import { describe, expect, it } from 'vitest';
import {
  EXIF_MAX_BYTES,
  ExifTooLarge,
  exifBlock,
  fileExif,
  sourceOrientation,
} from '../src/index.js';
import { pngWithExif } from '@imageprep/testkit';
import { MAKE, ascii, b64, build, golden } from './helpers.js';

interface FileCase {
  id: string;
  file: string | null;
  format?: string;
  exif_data?: Record<string, unknown>;
  refused?: { code: string; detail: string };
  orientation?: number;
}

const CASES = golden<FileCase[]>('files.json');
const byId = (id: string) => b64(CASES.find((c) => c.id === id)!.file!);

/** A WebP in the extended format whose only chunk beside VP8X is an EXIF one. */
function webpWithExif(block: Uint8Array): Buffer {
  const chunk = (fourcc: string, data: Uint8Array) => {
    const head = Buffer.alloc(8);
    head.write(fourcc, 0, 'latin1');
    head.writeUInt32LE(data.length, 4);
    return Buffer.concat([head, data, Buffer.alloc(data.length & 1)]);
  };
  const flags = Buffer.alloc(10);
  flags[0] = 0x08; // the EXIF chunk is there
  const body = Buffer.concat([Buffer.from('WEBP'), chunk('VP8X', flags), chunk('EXIF', block)]);
  const head = Buffer.from('RIFF\0\0\0\0', 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

/** An AVIF of only what the reader follows: the primary item's id, and an Exif item that describes it. */
function avifWithExif(block: Uint8Array): Buffer {
  const box = (type: string, ...body: Uint8Array[]) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(8 + body.reduce((total, part) => total + part.length, 0), 0);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, ...body]);
  };
  const u16 = (...values: number[]) => Buffer.from(values.flatMap((v) => [v >> 8, v & 0xff]));
  const u32 = (...values: number[]) =>
    Buffer.from(values.flatMap((v) => [v >>> 24, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]));
  const full = (version: number) => Buffer.from([version, 0, 0, 0]);
  const ftyp = box('ftyp', Buffer.from('avif\0\0\0\0avif', 'latin1'));
  const meta = (at: number) =>
    box(
      'meta',
      full(0),
      box('pitm', full(0), u16(1)),
      box('iinf', full(0), u16(1), box('infe', full(2), u16(2, 0), Buffer.from('Exif\0'))),
      box('iref', full(0), box('cdsc', u16(2, 1, 1))),
      // 4-byte offsets and lengths, one item (id 2) of one extent
      box('iloc', full(0), u16(0x4400, 1, 2, 0, 1), u32(at, block.length + 4)),
    );
  // the item starts with the offset of the TIFF header, here 0
  return Buffer.concat([ftyp, meta(ftyp.length + meta(0).length + 8), box('mdat', u32(0), block)]);
}

/** The cases too large for the golden file, built here. */
function rebuilt(id: string): Uint8Array {
  const header = Buffer.from('Exif\0\0', 'latin1');
  if (id === 'jpeg-over-the-cap') {
    const jpeg = byId('jpeg-xmp-only'); // no EXIF of its own
    const first = build([[MAKE, ascii('Cam')]], { padTo: 60_000 });
    const segments = [first, ...Array.from({ length: 4 }, () => new Uint8Array(60_000))].map(
      (part) => {
        const body = Buffer.concat([header, part]);
        const head = Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 0xff]);
        return Buffer.concat([head, body]);
      },
    );
    return Buffer.concat([jpeg.subarray(0, 2), ...segments, jpeg.subarray(2)]);
  }
  const size = id === 'png-exactly-the-cap' ? EXIF_MAX_BYTES : EXIF_MAX_BYTES + 1;
  const block = build([[MAKE, ascii('Cam')]], { padTo: size });
  if (id === 'webp-over-the-cap') return webpWithExif(block);
  if (id === 'avif-over-the-cap') return avifWithExif(block);
  if (!['png-over-the-cap', 'png-exactly-the-cap'].includes(id))
    throw new Error(`no recipe for ${id}`);
  return pngWithExif(byId('fixture:tiny.png'), block);
}

const fileOf = (c: FileCase) => (c.file === null ? rebuilt(c.id) : b64(c.file));

describe("an upload's exif_data is the stored golden's", () => {
  it('has its cases', () => {
    expect(CASES.length).toBeGreaterThan(80);
  });

  // without this, a hand-built file the reader could not follow would look the same as one with no EXIF
  it.each([
    ['WebP', webpWithExif],
    ['AVIF', avifWithExif],
  ])('takes a %s block of exactly the cap', (_format, make) => {
    const block = build([[MAKE, ascii('Cam')]], { padTo: EXIF_MAX_BYTES });
    expect(exifBlock(make(block), EXIF_MAX_BYTES)).toHaveLength(EXIF_MAX_BYTES);
  });

  it.each(CASES.map((c) => [c.id, c] as const))('%s', (_id, c) => {
    const data = fileOf(c);
    if (c.refused) {
      expect(() => fileExif(data, EXIF_MAX_BYTES)).toThrow(ExifTooLarge);
      try {
        fileExif(data, EXIF_MAX_BYTES);
      } catch (error) {
        expect((error as Error).message).toBe(c.refused.detail);
      }
      return;
    }
    expect(JSON.parse(JSON.stringify(fileExif(data, EXIF_MAX_BYTES)))).toEqual(c.exif_data);
  });
});

describe('the source orientation is the recorded one', () => {
  // the rebuilt JPEG starts from a file with an XMP orientation of its own
  const turned = CASES.filter(
    (c) => ['JPEG', 'PNG', 'WEBP'].includes(c.format ?? '') && c.id !== 'jpeg-over-the-cap',
  );

  it.each(turned.map((c) => [c.id, c] as const))('%s', (_id, c) => {
    expect(sourceOrientation(fileOf(c))).toBe(c.orientation);
  });

  it('leaves TIFF and AVIF to the decoder', () => {
    expect(sourceOrientation(byId('pillow-tiff-plain'))).toBeNull();
    expect(sourceOrientation(byId('fixture:gradient.avif'))).toBeNull();
    expect(sourceOrientation(Uint8Array.of(1, 2, 3))).toBeNull();
  });
});

describe('exif_block', () => {
  it("is a TIFF's whole file, never capped", () => {
    const tiff = byId('pillow-tiff-plain');
    expect(exifBlock(tiff, 4)).toBe(tiff);
  });

  it('is empty for a file that is no image', () => {
    expect(exifBlock(new TextEncoder().encode('not an image')).length).toBe(0);
    expect(fileExif(new Uint8Array())).toEqual({});
  });

  it('takes exactly the cap of 256 KiB', () => {
    const block = build([[MAKE, ascii('Cam')]], { padTo: EXIF_MAX_BYTES });
    const png = pngWithExif(byId('fixture:tiny.png'), block);
    expect(fileExif(png, EXIF_MAX_BYTES)).toEqual({ Make: 'Cam' });
  });
});
