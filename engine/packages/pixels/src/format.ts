// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Format conversion: encode a raster to jpeg, png, webp, avif (and tiff), with the quality
// search for a file-size target. The pixels are written as they are, in the job's working space, tagged with the
// space's profile when it is not sRGB (every format, JPEG included).
import { crc32 } from 'node:zlib';
import sharp, { type Sharp } from 'sharp';
import type { Raster, Encoded, OutputEdit } from './types.js';
import { StepError } from './types.js';
import { configureSharp, sharpOf, splitAlpha, bytes } from './raster.js';

export interface FormatInfo {
  readonly format: 'jpeg' | 'png' | 'webp' | 'avif' | 'tiff';
  readonly contentType: string;
}

export const FORMAT_MAP: Readonly<Record<string, FormatInfo>> = {
  jpeg: { format: 'jpeg', contentType: 'image/jpeg' },
  jpg: { format: 'jpeg', contentType: 'image/jpeg' },
  png: { format: 'png', contentType: 'image/png' },
  webp: { format: 'webp', contentType: 'image/webp' },
  avif: { format: 'avif', contentType: 'image/avif' },
};
const EXTRA_FORMATS: Readonly<Record<string, FormatInfo>> = {
  tiff: { format: 'tiff', contentType: 'image/tiff' },
  tif: { format: 'tiff', contentType: 'image/tiff' },
};

/** Formats whose size depends on the quality setting; PNG is lossless and ignores a size target. */
export const SIZE_TARGET_FORMATS: ReadonlySet<string> = new Set(['jpeg', 'jpg', 'webp', 'avif']);

export interface EncodeOptions {
  format?: string;
  quality?: number;
  dpi?: number | null;
  /** Changes the encoded bytes; the size target counts the result. */
  edit?: OutputEdit | null;
  /** The working space's ICC profile (`profileBytes`), null for sRGB. */
  icc?: Uint8Array | null;
  /** The job's cancel signal, checked between the encodes of a size search. */
  signal?: AbortSignal;
}

function lookup(fmt: string): FormatInfo {
  const key = fmt.toLowerCase().trim();
  const info = FORMAT_MAP[key] ?? EXTRA_FORMATS[key];
  if (!info) {
    throw new StepError(
      `Unsupported format '${fmt}'. Supported: [${Object.keys(FORMAT_MAP)
        .map((k) => `'${k}'`)
        .join(', ')}]`,
    );
  }
  return info;
}

/**
 * An uncompressed TIFF of the raster's samples with `icc` as its profile: how pixels get tagged with a profile libvips
 * keeps (no conversion). **One copy of the raster** (a tagged PNG held two, about 400 MB at 50 MP), and the
 * outputs encoded from it are byte for byte those of the tagged PNG.
 */
export function taggedTiff(r: Raster, icc: Uint8Array): Buffer {
  const SHORT = 3;
  const LONG = 4;
  const UNDEFINED = 7;
  const samples = r.channels;
  const data = bytes(r).subarray(0, r.width * r.height * samples);
  // [tag, type, values]; a value of more than four bytes goes after the directory
  const tags: Array<[number, number, number[] | Uint8Array]> = [
    [256, LONG, [r.width]],
    [257, LONG, [r.height]],
    [258, SHORT, Array<number>(samples).fill(8)],
    [259, SHORT, [1]], // no compression
    [262, SHORT, [2]], // RGB
    [273, LONG, [0]], // the one strip's offset, set below
    [277, SHORT, [samples]],
    [278, LONG, [r.height]],
    [279, LONG, [data.length]],
    [284, SHORT, [1]], // chunky
    ...(samples === 4 ? ([[338, SHORT, [2]]] as Array<[number, number, number[]]>) : []), // alpha, not premultiplied
    [34675, UNDEFINED, icc],
  ];
  const directory = Buffer.alloc(2 + tags.length * 12 + 4);
  directory.writeUInt16LE(tags.length, 0);
  const extra: Buffer[] = [];
  let at = 8 + directory.length; // where the next out-of-line value goes
  let stripField = 0;
  tags.forEach(([tag, type, values], i) => {
    const entry = 2 + i * 12;
    const width = type === SHORT ? 2 : type === LONG ? 4 : 1;
    const value = Buffer.alloc(values.length * width);
    if (values instanceof Uint8Array) value.set(values);
    else
      values.forEach((v, j) =>
        width === 2 ? value.writeUInt16LE(v, j * 2) : value.writeUInt32LE(v, j * 4),
      );
    directory.writeUInt16LE(tag, entry);
    directory.writeUInt16LE(type, entry + 2);
    directory.writeUInt32LE(values.length, entry + 4);
    if (tag === 273) stripField = entry + 8;
    if (value.length <= 4) value.copy(directory, entry + 8);
    else {
      directory.writeUInt32LE(at, entry + 8);
      // offsets are kept even, as the format asks
      const padded = value.length % 2 ? Buffer.concat([value, Buffer.alloc(1)]) : value;
      extra.push(padded);
      at += padded.length;
    }
  });
  directory.writeUInt32LE(at, stripField);
  const header = Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0]);
  return Buffer.concat([header, directory, ...extra, data]);
}

/** A JPEG with `icc` as an ICC_PROFILE APP2 segment after the JFIF/EXIF headers, without re-encoding. */
export function insertIccIntoJpeg(jpeg: Uint8Array, icc: Uint8Array): Uint8Array {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new StepError('not a JPEG');
  if (icc.length > 65519) throw new StepError("the ICC profile doesn't fit one APP2 segment");
  const body = Buffer.concat([Buffer.from('ICC_PROFILE\0\x01\x01', 'latin1'), icc]);
  const segment = Buffer.alloc(4 + body.length);
  segment.writeUInt16BE(0xffe2, 0);
  segment.writeUInt16BE(body.length + 2, 2);
  body.copy(segment, 4);
  let at = 2;
  // Keep APP0 (JFIF) and APP1 (EXIF) first, as encoders write them
  while (jpeg[at] === 0xff && (jpeg[at + 1] === 0xe0 || jpeg[at + 1] === 0xe1)) {
    at += 2 + ((jpeg[at + 2]! << 8) | jpeg[at + 3]!);
  }
  return Buffer.concat([jpeg.subarray(0, at), segment, jpeg.subarray(at)]);
}

/**
 * The density, and nothing else: a JFIF density (inches) in a JPEG when a `dpi` is set, a `pHYs`
 * chunk in a PNG when a `dpi` is set and none otherwise (libvips writes its own, 1000 pixels per metre, and with a
 * `dpi` that would be a second one, and a reader may take the last). WebP and AVIF carry none.
 * libvips' `withMetadata({density})` was not used: it also writes an EXIF block (with ColorSpace and the pixel
 * dimensions) and an sRGB profile into every format, which no output here has.
 */
export function withDensity(encoded: Uint8Array, format: string, dpi: number | null): Uint8Array {
  const b = Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  if (format === 'jpeg' && dpi) {
    const density = Math.max(1, Math.min(Math.round(dpi), 65535));
    const jfif = Buffer.from([
      0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0,
    ]);
    jfif.writeUInt16BE(density, 12);
    jfif.writeUInt16BE(density, 14);
    // replace the encoder's JFIF segment, else add one right after SOI
    const has = b[2] === 0xff && b[3] === 0xe0 && b.toString('latin1', 6, 10) === 'JFIF';
    const rest = has ? 2 + 2 + b.readUInt16BE(4) : 2;
    return Buffer.concat([b.subarray(0, 2), jfif, b.subarray(rest)]);
  }
  if (format !== 'png') return encoded;
  const ihdrEnd = 8 + 8 + 13 + 4;
  const parts: Buffer[] = [b.subarray(0, ihdrEnd)];
  if (dpi) {
    const body = Buffer.alloc(9);
    const ppm = Math.trunc(dpi / 0.0254 + 0.5);
    body.writeUInt32BE(ppm, 0);
    body.writeUInt32BE(ppm, 4);
    body[8] = 1;
    const typeAndBody = Buffer.concat([Buffer.from('pHYs', 'latin1'), body]);
    const chunk = Buffer.alloc(12 + body.length);
    chunk.writeUInt32BE(body.length, 0);
    typeAndBody.copy(chunk, 4);
    chunk.writeUInt32BE(crc32(typeAndBody), 8 + body.length);
    parts.push(chunk);
  }
  // every other chunk as it is; any pHYs the encoder wrote goes
  for (let at = ihdrEnd; at + 12 <= b.length;) {
    const end = at + 12 + b.readUInt32BE(at);
    if (end > b.length) {
      parts.push(b.subarray(at));
      break;
    }
    const isPhys =
      b[at + 4] === 0x70 && b[at + 5] === 0x48 && b[at + 6] === 0x59 && b[at + 7] === 0x73;
    if (!isPhys) parts.push(b.subarray(at, end));
    at = end;
  }
  return Buffer.concat(parts);
}

type Make = () => Sharp;

/** The encoder's input: the raster as it is, or (with a profile) a tagged, uncompressed TIFF of it. */
function source(r: Raster, icc: Uint8Array | null, dropAlpha: boolean): Make {
  configureSharp();
  const base = dropAlpha && r.channels === 4 ? splitAlpha(r).rgb : r;
  if (!icc) return () => sharpOf(base);
  const buf = taggedTiff(base, icc);
  return () => sharp(buf, { limitInputPixels: false }).keepIccProfile();
}

async function encodeFrom(
  make: Make,
  info: FormatInfo,
  o: Required<Pick<EncodeOptions, 'quality'>> & EncodeOptions,
): Promise<Uint8Array> {
  let p = make();
  const quality = Number.isFinite(o.quality)
    ? Math.max(1, Math.min(Math.trunc(o.quality), 100))
    : 90;
  switch (info.format) {
    case 'jpeg':
      p = p.jpeg({
        quality,
        optimiseCoding: true,
        chromaSubsampling: quality < 95 ? '4:2:0' : '4:4:4',
        mozjpeg: false,
      });
      break;
    case 'webp':
      p = p.webp({ quality, effort: 4 });
      break;
    case 'avif':
      p = p.avif({ quality, effort: 3, chromaSubsampling: '4:2:0' });
      break;
    case 'png':
      p = p.png({ compressionLevel: 9 });
      break;
    default:
      p = p.tiff({
        compression: 'lzw',
        ...(o.dpi ? { xres: o.dpi / 25.4, yres: o.dpi / 25.4 } : {}),
      });
  }
  const out = await p.toBuffer();
  const encoded = new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  const dense = withDensity(encoded, info.format, o.dpi || null);
  return o.edit ? o.edit(dense) : dense;
}

/** `convert_format`: the encoded bytes and the content type. */
export async function convertFormat(r: Raster, options: EncodeOptions = {}): Promise<Encoded> {
  const info = lookup(options.format ?? 'jpeg');
  bytes(r);
  const make = source(r, options.icc ?? null, info.format === 'jpeg');
  const out = await encodeFrom(make, info, { ...options, quality: options.quality ?? 90 });
  return { bytes: out, contentType: info.contentType };
}

export interface TargetSizeOptions extends EncodeOptions {
  targetBytes: number;
  maxQuality?: number;
  minQuality?: number;
}

/**
 * `encode_to_target_size`: the highest quality in [min, max] whose output fits `targetBytes` (a binary search over the
 * normal encoder, so mode, DPI, edit and ICC handling are the same and count toward the target). If even `min` is too
 * big its output is returned (the caller compares); a format with no quality is encoded once at `max`.
 */
export async function encodeToTargetSize(
  r: Raster,
  options: TargetSizeOptions,
): Promise<Encoded & { qualityUsed: number }> {
  const info = lookup(options.format ?? 'jpeg');
  const clampQ = (v: number | undefined, d: number) =>
    Math.max(1, Math.min(Math.trunc(Number.isFinite(v) ? v! : d), 100));
  const maxQ = clampQ(options.maxQuality, 90);
  const minQ = Math.min(clampQ(options.minQuality, 30), maxQ);
  const make = source(r, options.icc ?? null, info.format === 'jpeg');
  const at = (quality: number) => encodeFrom(make, info, { ...options, quality });

  const first = await at(maxQ);
  const sizeTarget = SIZE_TARGET_FORMATS.has((options.format ?? 'jpeg').toLowerCase().trim());
  if (!sizeTarget || first.length <= options.targetBytes) {
    return { bytes: first, contentType: info.contentType, qualityUsed: maxQ };
  }
  let best: { bytes: Uint8Array; quality: number } | null = null;
  let low = minQ;
  let high = maxQ - 1;
  while (low <= high) {
    if (options.signal?.aborted) throw new StepError('The job was cancelled.');
    const mid = Math.floor((low + high) / 2);
    const candidate = await at(mid);
    if (candidate.length <= options.targetBytes) {
      best = { bytes: candidate, quality: mid };
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  if (!best) return { bytes: await at(minQ), contentType: info.contentType, qualityUsed: minQ };
  return { bytes: best.bytes, contentType: info.contentType, qualityUsed: best.quality };
}
