// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Hostile and malformed input (found in review): the loader allow-list, truncated files, ICC
// structure, the private profile folder, watermark bounds and arithmetic, the fontconfig override and cancellation.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  MAX_WATERMARK_CHARS,
  alpha8,
  configureSharp,
  decode,
  decodeResized,
  encodeToTargetSize,
  fontconfigXml,
  iccDescription,
  insertIccIntoJpeg,
  overlayTooLarge,
  PNG_MAX_TEXT_CHUNK,
  pngHeaderIntact,
  probe,
  profileBytes,
  profilePath,
  rotateArbitrary,
  setLimits,
  DEFAULT_LIMITS,
  textWatermark,
  thumbnailsFromFile,
  validIcc,
} from '../src/index.js';
import { fixture, pattern, solid } from './helpers.js';

const NOT_AN_IMAGE = { message: 'File is not a valid image.', code: 'invalid_image' };

describe('the decoders libvips may use', () => {
  it('are only the five: SVG and every other type are blocked even when called directly', async () => {
    configureSharp();
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>',
    );
    await expect(sharp(svg).metadata()).rejects.toThrow();
    // each type sharp can write but the app does not open
    const open = new Set(['jpeg', 'png', 'webp', 'heif', 'avif', 'tiff', 'raw']);
    const others = Object.entries(sharp.format).filter(
      ([name, { input, output }]) => input.buffer && output.buffer && !open.has(name),
    );
    expect(others.length).toBeGreaterThan(0);
    for (const [name] of others) {
      const file = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } })
        .toFormat(name as 'png')
        .toBuffer();
      await expect(sharp(file).metadata(), name).rejects.toThrow();
    }
    expect((await sharp(Buffer.from(fixture('gradient.png'))).metadata()).format).toBe('png');
  });

  it('refuses a file whose magic bytes name a format its body is not', async () => {
    const svg = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>'),
    ]);
    await expect(probe(new Uint8Array(svg))).rejects.toMatchObject(NOT_AN_IMAGE);
  });

  it('refuses a HEIF of the generic brand, and a truncated file at decode', async () => {
    const avif = Buffer.from(fixture('gradient.avif'));
    const at = avif.indexOf('ftyp');
    const generic = Buffer.from(avif);
    generic.write('mif1', at + 4, 'latin1');
    await expect(probe(new Uint8Array(generic))).rejects.toMatchObject(NOT_AN_IMAGE);

    const jpeg = fixture('gradient.jpg');
    const cut = jpeg.subarray(0, Math.floor(jpeg.length * 0.6));
    expect((await probe(cut)).format).toBe('jpeg'); // the header is whole
    await expect(decode(cut)).rejects.toThrow();
    await expect(decodeResized(cut, 'srgb', { width: 10 })).rejects.toThrow();
  });

  it('decodes a JPEG with only a libjpeg warning, to the same pixels', async () => {
    // two stray bytes before the SOS marker: libjpeg warns "Corrupt JPEG data: 2 extraneous bytes before marker
    // 0xda"; it decodes to the clean file's pixels
    const jpeg = Buffer.from(fixture('gradient.jpg'));
    const sos = jpeg.indexOf(Buffer.from([0xff, 0xda]));
    const stray = Buffer.concat([jpeg.subarray(0, sos), Buffer.from([0, 0]), jpeg.subarray(sos)]);
    await expect(sharp(stray, { failOn: 'warning' }).raw().toBuffer()).rejects.toThrow(
      'extraneous bytes before marker',
    );
    const input = new Uint8Array(stray);
    expect((await probe(input)).format).toBe('jpeg');
    const clean = await decode(fixture('gradient.jpg'));
    const warned = await decode(input);
    expect(Buffer.from(warned.raster.data as Uint8Array)).toEqual(
      Buffer.from(clean.raster.data as Uint8Array),
    );
    expect((await decodeResized(input, 'srgb', { width: 10 })).raster.width).toBe(10);
  });

  it('refuses a PNG with a bad CRC before IDAT, and takes one after it', async () => {
    // a flipped CRC byte in IHDR or in a tEXt before IDAT is
    // refused; in IDAT, in IEND or in a tEXt after IDAT it decodes. sharp at failOn
    // 'truncated' decodes all five, so probe walks the chunks before IDAT itself.
    const png = await sharp(Buffer.from(solid(8, 8, [10, 200, 30]).data as Uint8Array), {
      raw: { width: 8, height: 8, channels: 3 },
    })
      .png()
      .toBuffer();
    const chunks: Buffer[] = [];
    for (let at = 8; at < png.length;) {
      const n = png.readUInt32BE(at);
      chunks.push(png.subarray(at, at + 12 + n));
      at += 12 + n;
    }
    const name = (c: Buffer) => c.toString('latin1', 4, 8);
    const ihdr = chunks.find((c) => name(c) === 'IHDR')!;
    const idat = Buffer.concat(chunks.filter((c) => name(c) === 'IDAT'));
    const iend = chunks.find((c) => name(c) === 'IEND')!;
    const text = Buffer.alloc(12 + 3);
    text.writeUInt32BE(3, 0);
    text.write('tEXtk\0v', 4, 'latin1');
    text.writeUInt32BE(crc32(text.subarray(4, 11)), 11);
    const file = (...parts: Buffer[]) => Buffer.concat([png.subarray(0, 8), ...parts]);
    const flip = (c: Buffer) => {
      const bad = Buffer.from(c);
      bad[bad.length - 1]! ^= 1;
      return bad;
    };
    const ok = async (b: Buffer) => (await decode(new Uint8Array(b))).raster.width;
    expect(await ok(file(ihdr, text, idat, iend))).toBe(8);
    for (const bad of [file(flip(ihdr), text, idat, iend), file(ihdr, flip(text), idat, iend)]) {
      await expect(probe(new Uint8Array(bad))).rejects.toMatchObject(NOT_AN_IMAGE);
      await expect(sharp(bad, { failOn: 'truncated' }).raw().toBuffer()).resolves.toBeDefined();
    }
    expect(await ok(file(ihdr, text, flip(idat), iend))).toBe(8);
    expect(await ok(file(ihdr, text, idat, flip(iend)))).toBe(8);
    expect(await ok(file(ihdr, idat, flip(text), iend))).toBe(8);
    // a chunk type that is not four word characters, and a header chunk running past the end
    const odd = Buffer.from(text);
    odd.write('tE-t', 4, 'latin1');
    expect(pngHeaderIntact(file(ihdr, odd, idat, iend))).toBe(false);
    expect(pngHeaderIntact(file(ihdr, text.subarray(0, 10)))).toBe(false);
    expect(pngHeaderIntact(file(ihdr))).toBe(false); // no IDAT
  });

  it('refuses the PNG text and profile chunks past the limits, before IDAT and after it', async () => {
    // Each outcome is part of the upload contract; libvips decodes all of them
    const png = await sharp(Buffer.from(solid(8, 8, [10, 200, 30]).data as Uint8Array), {
      raw: { width: 8, height: 8, channels: 3 },
    })
      .png()
      .toBuffer();
    const parts: Buffer[] = [];
    for (let at = 8; at < png.length;) {
      const n = png.readUInt32BE(at);
      parts.push(png.subarray(at, at + 12 + n));
      at += 12 + n;
    }
    const [ihdr, ...tail] = parts;
    const iend = tail.pop()!;
    const idat = Buffer.concat(tail);
    const chunk = (type: string, body: Buffer) => {
      const c = Buffer.alloc(12 + body.length);
      c.writeUInt32BE(body.length, 0);
      c.write(type, 4, 'latin1');
      body.copy(c, 8);
      c.writeUInt32BE(crc32(c.subarray(4, 8 + body.length)), 8 + body.length);
      return c;
    };
    const MB = PNG_MAX_TEXT_CHUNK;
    const z = (n: number) => deflateSync(Buffer.alloc(n, 0x61), { level: 9 });
    const ztxt = (n: number, key = 'k', method = 0) =>
      chunk(
        'zTXt',
        Buffer.concat([Buffer.from(`${key}\0`, 'latin1'), Buffer.from([method]), z(n)]),
      );
    const itxt = (n: number, compressed: boolean, method = 0) =>
      chunk(
        'iTXt',
        Buffer.concat([
          Buffer.from([0x6b, 0, compressed ? 1 : 0, method, 0, 0]),
          compressed ? z(n) : Buffer.alloc(n, 0x61),
        ]),
      );
    const text = (n: number) =>
      chunk('tEXt', Buffer.concat([Buffer.from('k\0'), Buffer.alloc(n, 0x61)]));
    const iccp = (n: number, method = 0) =>
      chunk('iCCP', Buffer.concat([Buffer.from([0x70, 0, method]), z(n)]));
    const file = (before: Buffer[], after: Buffer[] = []) =>
      Buffer.concat([png.subarray(0, 8), ihdr!, ...before, idat, ...after, iend]);
    const cases: [string, Buffer, boolean][] = [
      ['zTXt at the limit', file([ztxt(MB)]), true],
      ['zTXt one byte over', file([ztxt(MB + 1)]), false],
      ['zTXt over, after IDAT', file([], [ztxt(MB + 1)]), false],
      ['zTXt over, no key', file([ztxt(MB + 1, '')]), false],
      ['zTXt, compression method 1', file([ztxt(10, 'k', 1)]), false],
      ['zTXt, a corrupt stream', file([chunk('zTXt', Buffer.from('k\0\0garbage'))]), true],
      [
        'zTXt, truncated but past the limit',
        file([chunk('zTXt', Buffer.concat([Buffer.from('k\0\0'), z(2 * MB).subarray(0, -8)]))]),
        false,
      ],
      ['iTXt compressed, over', file([itxt(MB + 1, true)]), false],
      ['iTXt compressed with method 1, over (ignored)', file([itxt(MB + 1, true, 1)]), true],
      ['iTXt plain, over', file([itxt(MB + 1, false)]), true],
      ['tEXt over', file([text(MB + 1)]), true],
      ['iCCP over', file([iccp(MB + 1)]), false],
      ['iCCP, compression method 1', file([iccp(10, 1)]), false],
      ['64 MiB of text', file(Array.from({ length: 64 }, () => ztxt(MB - 16))), true],
      ['over 64 MiB of text', file(Array.from({ length: 65 }, () => ztxt(MB))), false],
      [
        'over 64 MiB, after IDAT',
        file(
          [],
          Array.from({ length: 65 }, () => ztxt(MB)),
        ),
        false,
      ],
      [
        '64 MiB and a tEXt of 100',
        file([...Array.from({ length: 64 }, () => ztxt(MB)), text(100)]),
        false,
      ],
    ];
    for (const [name, bytes, pillowTakes] of cases) {
      expect(pngHeaderIntact(new Uint8Array(bytes)), name).toBe(pillowTakes);
      if (!pillowTakes)
        await expect(probe(new Uint8Array(bytes)), name).rejects.toMatchObject(NOT_AN_IMAGE);
    }
    // libvips takes the refused ones: the walk, not the decoder, is what refuses them
    await expect(
      sharp(cases[1]![1], { failOn: 'truncated' }).raw().toBuffer(),
    ).resolves.toBeDefined();
  });
});

describe('an embedded ICC profile', () => {
  const good = () => Buffer.from(profileBytes('display_p3')!);

  it('reaches lcms only when its structure is sound', () => {
    expect(validIcc(good())).toBe(true);
    expect(validIcc(good().subarray(0, 131))).toBe(false);
    const sizeLies = good();
    sizeLies.writeUInt32BE(sizeLies.length + 4, 0);
    expect(validIcc(sizeLies)).toBe(false);
    // bytes after the declared size (a padded profile) are ignored, as lcms ignores them; the tags stay inside it
    const padded = Buffer.concat([good(), Buffer.alloc(16)]);
    expect(validIcc(padded)).toBe(true);
    expect(iccDescription(padded)).toBe(iccDescription(good()));
    const short = good();
    short.writeUInt32BE(131, 0);
    expect(validIcc(short)).toBe(false);
    const tagPastSize = good();
    tagPastSize.writeUInt32BE(tagPastSize.length - 4, 0); // the last tag now ends past the declared size
    expect(validIcc(tagPastSize)).toBe(false);
    const noSignature = good();
    noSignature.write('xxxx', 36, 'latin1');
    expect(validIcc(noSignature)).toBe(false);
    const version = good();
    version[8] = 9;
    expect(validIcc(version)).toBe(false);
    const space = good();
    space.write('XYZ ', 16, 'latin1');
    expect(validIcc(space)).toBe(false);
    const pcs = good();
    pcs.write('RGB ', 20, 'latin1');
    expect(validIcc(pcs)).toBe(false);
    const tags = good();
    tags.writeUInt32BE(5000, 128);
    expect(validIcc(tags)).toBe(false);
    const outside = good();
    outside.writeUInt32BE(outside.length, 132 + 4); // the first tag starts past the end
    expect(validIcc(outside)).toBe(false);
    expect(iccDescription(outside)).toBeNull();
  });

  it('has its description cleaned of control characters', () => {
    const p = good();
    const at = p.indexOf('Display P3');
    p.write('\u0007', at + 1, 'latin1');
    expect(iccDescription(p)).toBe('Dsplay P3 (A1SI)');
  });

  it('is written to a private folder, and a file changed behind our back is written again', () => {
    const p = profileBytes('adobe_rgb')!;
    const file = profilePath(p);
    expect(file).toMatch(/imageprep-icc-[^/\\]+[/\\][0-9a-f]{24}\.icc$/);
    writeFileSync(file, 'not a profile');
    // a temporary file left by a failed write does not block the next one (each write takes a random name)
    const dir = path.dirname(file);
    for (const name of readdirSync(dir)) expect(name.endsWith('.tmp')).toBe(false);
    // (the old name, `.<hash>.<pid>.<count>.tmp`, came back after a failure and every later `wx` failed with EEXIST)
    const hash = createHash('sha256').update(p).digest('hex').slice(0, 12);
    for (let n = 0; n < 8; n++)
      writeFileSync(path.join(dir, `.${hash}.${process.pid}.${n}.tmp`), 'x');
    const again = profilePath(p);
    expect(readFileSync(again).equals(Buffer.from(p))).toBe(true);
  });

  it('that is unsound sends a thumbnail through decode, which ignores it', async () => {
    const bad = new Uint8Array(300).fill(7);
    const jpeg = insertIccIntoJpeg(fixture('gradient.jpg'), bad);
    const thumbs = await thumbnailsFromFile(jpeg, [32]);
    expect(thumbs[0]!.width).toBe(32);
  });
});

describe('the watermark', () => {
  it('blends at the textbook "over": white at opacity 0.5 on grey 100 is 177, never brighter', async () => {
    const out = await textWatermark(solid(240, 80, [100, 100, 100]), {
      text: 'MMMM',
      position: 'center',
      opacity: 0.5,
      fontSize: 40,
    });
    let max = 0;
    for (const v of out.data as Uint8Array) max = Math.max(max, v);
    // full glyph coverage: (255 * 127 + 100 * 128) / 255 = 177.2
    expect(max).toBe(177);
  });

  it('is bounded (A-P06): text length, font size, opacity, and an unknown position is the bottom right', async () => {
    const r = solid(120, 60, [0, 0, 0]);
    await expect(textWatermark(r, { text: 'x'.repeat(MAX_WATERMARK_CHARS + 1) })).rejects.toThrow(
      `longer than ${MAX_WATERMARK_CHARS}`,
    );
    // the text cap is the engine's own (accepted.json A-P06), in code points: 200 emoji are 400
    // UTF-16 units and still allowed
    const emoji = '\u{1F600}'.repeat(MAX_WATERMARK_CHARS);
    expect(emoji.length).toBe(2 * MAX_WATERMARK_CHARS);
    expect((await textWatermark(r, { text: emoji, fontSize: 4 })).width).toBe(120);
    for (const fontSize of [0, NaN]) {
      await expect(textWatermark(r, { text: 'a', fontSize })).rejects.toThrow('font size');
    }
    // no font-size ceiling; only the overlay's area is bounded, at the decompression-bomb threshold
    expect(overlayTooLarge(MAX_WATERMARK_CHARS, 235)).toBe(false); // the largest default size: min side 7,071 px at 50 MP
    expect(overlayTooLarge(1, 9000)).toBe(true);
    try {
      setLimits({ maxPixels: 1000 });
      await expect(textWatermark(r, { text: 'abcd', fontSize: 30 })).rejects.toThrow('too large');
    } finally {
      setLimits({ ...DEFAULT_LIMITS });
    }
    expect(await textWatermark(r, { text: 'abc', opacity: 0 })).toBe(r);
    expect(await textWatermark(r, { text: '\u0001\u0002' })).toBe(r);
    expect(alpha8(NaN)).toBe(0);
    expect(alpha8(2)).toBe(255);
    expect(alpha8(0.5)).toBe(127);
    const corner = await textWatermark(r, { text: 'ab', opacity: 1 });
    const proto = await textWatermark(r, { text: 'ab', opacity: 1, position: '__proto__' });
    const unknown = await textWatermark(r, { text: 'ab', opacity: 1, position: 'nowhere' });
    expect(
      Buffer.from(proto.data as Uint8Array).equals(Buffer.from(corner.data as Uint8Array)),
    ).toBe(true);
    expect(
      Buffer.from(unknown.data as Uint8Array).equals(Buffer.from(corner.data as Uint8Array)),
    ).toBe(true);
  });

  it("renders under the engine's own fontconfig: no font folders, fixed rendering", () => {
    const xml = fontconfigXml('/tmp/a&b');
    expect(xml).not.toContain('<dir');
    expect(xml).toContain('<cachedir>/tmp/a&amp;b</cachedir>');
    expect(xml).toContain('<const>hintnone</const>');
    expect(xml).toContain('<const>none</const>');
  });
});

describe('a cancelled job', () => {
  it('stops a size search between encodes and a rotation between rows', async () => {
    const stop = new AbortController();
    stop.abort();
    await expect(
      encodeToTargetSize(pattern(64, 64), {
        format: 'jpeg',
        targetBytes: 10,
        signal: stop.signal,
      }),
    ).rejects.toThrow('cancelled');
    expect(() => rotateArbitrary(pattern(40, 40), 30, true, null, stop.signal)).toThrow(
      'cancelled',
    );
  });
});
