// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The source orientation read from XMP or a PNG raw profile, and what an output carries of its source: nothing.
import { crc32, deflateSync } from 'node:zlib';
import {
  fileExif,
  jpegMetadata,
  pngMetadata,
  sourceOrientation,
  webpMetadata,
} from '@imageprep/exif';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { convertFormat, decode, decodeResized, probe, thumbnailsFromFile } from '../src/index.js';
import { encodePng, fixture, pattern } from './helpers.js';

// A JPEG or PNG carrying only an XMP orientation, or an ImageMagick raw profile
async function jpegWith(app1: Buffer | null): Promise<Uint8Array> {
  const base = await sharp(
    Buffer.from((await decode(await encodePng(pattern(60, 40)))).raster.data as Uint8Array),
    {
      raw: { width: 60, height: 40, channels: 3 },
    },
  )
    .jpeg()
    .toBuffer();
  if (!app1) return base;
  const head = Buffer.from([0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 0xff]);
  return Buffer.concat([base.subarray(0, 2), head, app1, base.subarray(2)]);
}

const xmp = (orientation: number) =>
  Buffer.from(
    `http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:Description tiff:Orientation="${orientation}"/></x:xmpmeta>`,
    'latin1',
  );

function pngChunk(type: string, body: Buffer): Buffer {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, 'latin1');
  body.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
  return out;
}

describe("the orientation is read from every place it lives, not only libvips'", () => {
  it('turns a JPEG whose orientation is in XMP, which libvips does not read', async () => {
    const file = await jpegWith(xmp(6));
    const p = await probe(file);
    expect([p.orientation, p.decoderOrientation]).toEqual([6, 1]);
    const d = await decode(file);
    expect([d.raster.width, d.raster.height, d.orientation]).toEqual([40, 60, 6]);
    expect(d.recordOrientation).toBe(true);
    // the fused path would not turn it: the two-step path does
    const fused = await decodeResized(file, 'srgb', { mode: 'fit', width: 20, height: 30 });
    expect([fused.raster.width, fused.raster.height]).toEqual([20, 30]);
    expect(fused.fused).toBe(false);
    // thumbnails of the stored file are upright as well
    const t = await thumbnailsFromFile(file, [96]);
    expect([t[0]!.width, t[0]!.height]).toEqual([40, 60]); // never enlarged;
  });

  it('turns a PNG whose orientation is an ImageMagick raw profile', async () => {
    const png = Buffer.from(await encodePng(pattern(60, 40)));
    const tiff = Buffer.from('4d4d002a00000008000101120003000000010008000000000000', 'hex'); // Orientation 8
    const hex = `\nexif\n${String(tiff.length).padStart(8)}\n${tiff.toString('hex')}\n`;
    const text = pngChunk('tEXt', Buffer.from(`Raw profile type exif\0${hex}`, 'latin1'));
    const at = png.indexOf('IDAT') - 4;
    const file = new Uint8Array(Buffer.concat([png.subarray(0, at), text, png.subarray(at)]));
    expect(sourceOrientation(file)).toBe(8);
    const d = await decode(file);
    expect([d.raster.width, d.raster.height, d.orientation]).toEqual([40, 60, 8]);
  });

  it('keeps the fused path when libvips agrees', async () => {
    const png = await encodePng(pattern(60, 40));
    const fused = await decodeResized(png, 'srgb', { mode: 'fit', width: 30, height: 20 });
    expect(fused.fused).toBe(true);
  });
});

// The metadata a source carries (EXIF with GPS, XMP, a profile) never reaches an output: the encoder is handed
// pixels, so there is nothing to strip, and `dpi` (libvips' density) must not bring a block in (`TestStripMetadata`).
describe("an output carries none of the source's metadata", () => {
  const sources = ['exif_minimal.jpg', 'gradient_icc_adobergb.jpg', 'orient_6.jpg'];

  it.each(sources)('%s', async (name) => {
    const source = fixture(name);
    const before = jpegMetadata(source);
    expect(before.exif !== null || before.xmp !== null || name.includes('icc')).toBe(true);
    const decoded = await decode(source);
    for (const format of ['jpeg', 'png', 'webp', 'avif']) {
      for (const dpi of [null, 300]) {
        const out = await convertFormat(decoded.raster, { format, quality: 80, dpi });
        expect(fileExif(out.bytes), `${format} dpi ${String(dpi)}`).toEqual({});
        expect(jpegMetadata(out.bytes).xmp).toBeNull();
        expect(pngMetadata(out.bytes, true).xmp).toBeNull();
        expect(webpMetadata(out.bytes).xmp).toBeNull();
      }
    }
  });
});

// Metadata a source can carry that is not EXIF or XMP: PNG text chunks and a raw profile, an IPTC record (APP13), a
// JUMBF box (APP11) and a comment. A canary string in each must be in no output.
describe('no other metadata reaches an output either', () => {
  const CANARY = 'canary-7f3a';

  async function assertNone(source: Uint8Array) {
    expect(Buffer.from(source).includes(CANARY)).toBe(true);
    const decoded = await decode(source);
    for (const format of ['jpeg', 'png', 'webp', 'avif']) {
      for (const dpi of [null, 300]) {
        const out = await convertFormat(decoded.raster, { format, quality: 80, dpi });
        expect(Buffer.from(out.bytes).includes(CANARY), `${format} dpi ${String(dpi)}`).toBe(false);
      }
    }
  }

  it('a PNG with text, compressed text, international text, a raw profile and eXIf chunks', async () => {
    const png = Buffer.from(await encodePng(pattern(32, 24)));
    const chunks = Buffer.concat([
      pngChunk('tEXt', Buffer.from(`Author\0${CANARY}`, 'latin1')),
      pngChunk(
        'zTXt',
        Buffer.concat([Buffer.from('Comment\0\0'), deflateSync(Buffer.from(CANARY))]),
      ),
      pngChunk(
        'iTXt',
        Buffer.concat([
          Buffer.from('XML:com.adobe.xmp\0\0\0\0\0'),
          Buffer.from(`tiff:Orientation="1" ${CANARY}`),
        ]),
      ),
      pngChunk(
        'tEXt',
        Buffer.from(
          `Raw profile type exif\0\nexif\n 8\n${Buffer.from(CANARY).toString('hex')}\n`,
          'latin1',
        ),
      ),
      pngChunk('eXIf', Buffer.from(`MM\0*\0\0\0\b\0\0\0\0\0\0${CANARY}`, 'latin1')),
    ]);
    const at = png.indexOf('IDAT') - 4;
    await assertNone(
      new Uint8Array(Buffer.concat([png.subarray(0, at), chunks, png.subarray(at)])),
    );
  });

  it('a JPEG with an IPTC record, a JUMBF box, a comment and XMP', async () => {
    const base = await jpegWith(null);
    const segment = (marker: number, body: Buffer) =>
      Buffer.concat([
        Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff]),
        body,
      ]);
    const segments = Buffer.concat([
      segment(0xed, Buffer.from(`Photoshop 3.0\x008BIM\x04\x04${CANARY}`, 'latin1')), // APP13: IPTC
      segment(0xeb, Buffer.from(`JP\0\0jumb${CANARY}`, 'latin1')), // APP11: JUMBF
      segment(0xfe, Buffer.from(CANARY)), // COM
      segment(0xe1, xmp(1)),
      segment(0xe1, Buffer.from(`Exif\0\0MM\0*\0\0\0\b\0\0\0\0\0\0${CANARY}`, 'latin1')),
    ]);
    const file = new Uint8Array(Buffer.concat([base.subarray(0, 2), segments, base.subarray(2)]));
    expect(jpegMetadata(file).xmp).not.toBeNull();
    // the canary is in the comment and the other segments, so it is in the source
    expect(Buffer.from(file).includes(CANARY)).toBe(true);
    await assertNone(file);
  });
});
