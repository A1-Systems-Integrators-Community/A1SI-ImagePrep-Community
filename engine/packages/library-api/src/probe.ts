// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The upload probe: width, height and EXIF of an upload. `headerProbeWith` reads the dimensions from the file header
// (no decode) and, given the `exif` package's port, the bounded EXIF read. The app runs it in a `parse`
// worker (`tasks`' `workerProbe` is the `UploadProbe` the sidecar passes); run directly, it reads in this process.
import { crc32 } from 'node:zlib';
import { ImageSafetyError, validateImageDimensions, type Limits } from './safety.js';

export interface ProbeResult {
  width: number;
  height: number;
  exif: Record<string, unknown>;
}

/** Refusal of a file the probe could not read (`invalid_image`), past the pixel guard (`decompression_bomb`) or over a
 *  limit (an `ImageSafetyError`). Anything else it throws is `invalid_image`. */
export class ProbeRefusal extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'ProbeRefusal';
  }
}

export interface UploadProbe {
  /** The upload's size and EXIF; throws `ProbeRefusal` or `ImageSafetyError`. */
  parse(data: Buffer, limits: Limits): Promise<ProbeResult>;
  /** Only the header's size (the sync score route and imported outputs). */
  headerSize(data: Buffer, limits: Limits): Promise<{ width: number; height: number }>;
}

const invalid = () => new ProbeRefusal('invalid_image');

function jpegSize(d: Buffer): [number, number] {
  let i = 2;
  while (i + 9 < d.length) {
    if (d[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = d[i + 1]!;
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const length = d.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return [d.readUInt16BE(i + 7), d.readUInt16BE(i + 5)];
    }
    i += 2 + length;
  }
  throw invalid();
}

function pngSize(d: Buffer): [number, number] {
  if (d.length < 33 || d.toString('latin1', 12, 16) !== 'IHDR') throw invalid();
  return [d.readUInt32BE(16), d.readUInt32BE(20)];
}

/** Verifies a PNG: every chunk's length and CRC, ending at IEND. Only what can be checked without decoding: a corrupt
 *  body behind a good header is refused here. */
function pngIntact(d: Buffer): boolean {
  let at = 8;
  while (at + 12 <= d.length) {
    const length = d.readUInt32BE(at);
    const end = at + 8 + length;
    if (end + 4 > d.length) return false;
    if (crc32(d.subarray(at + 4, end)) !== d.readUInt32BE(end)) return false;
    if (d.toString('latin1', at + 4, at + 8) === 'IEND') return true;
    at = end + 4;
  }
  return false;
}

function webpSize(d: Buffer): [number, number] {
  const kind = d.toString('latin1', 12, 16);
  if (kind === 'VP8X' && d.length >= 30) return [d.readUIntLE(24, 3) + 1, d.readUIntLE(27, 3) + 1];
  if (kind === 'VP8L' && d.length >= 25) {
    const bits = d.readUInt32LE(21);
    return [(bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1];
  }
  if (kind === 'VP8 ' && d.length >= 30)
    return [d.readUInt16LE(26) & 0x3fff, d.readUInt16LE(28) & 0x3fff];
  throw invalid();
}

function tiffSize(d: Buffer): [number, number] {
  const le = d.toString('latin1', 0, 2) === 'II';
  const u16 = (o: number) => (le ? d.readUInt16LE(o) : d.readUInt16BE(o));
  const u32 = (o: number) => (le ? d.readUInt32LE(o) : d.readUInt32BE(o));
  if (d.length < 8 || u16(2) !== 42) throw invalid();
  const ifd = u32(4);
  if (ifd + 2 > d.length) throw invalid();
  const count = u16(ifd);
  let width = 0;
  let height = 0;
  for (let n = 0; n < count && ifd + 2 + n * 12 + 12 <= d.length; n++) {
    const at = ifd + 2 + n * 12;
    const tag = u16(at);
    const type = u16(at + 2);
    const value = type === 3 ? u16(at + 8) : u32(at + 8);
    if (tag === 256) width = value;
    if (tag === 257) height = value;
  }
  if (!width || !height) throw invalid();
  return [width, height];
}

function avifSize(d: Buffer): [number, number] {
  const at = d.indexOf('ispe', 0, 'latin1');
  if (at < 0 || at + 16 > d.length) throw invalid();
  return [d.readUInt32BE(at + 8), d.readUInt32BE(at + 12)];
}

function headerDimensions(d: Buffer): [number, number] {
  const [width, height] = sizeByFormat(d);
  // An image with a zero side is unreadable, before any dimension check.
  if (width <= 0 || height <= 0) throw invalid();
  return [width, height];
}

function sizeByFormat(d: Buffer): [number, number] {
  try {
    if (d.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return jpegSize(d);
    if (d.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return pngSize(d);
    if (d.toString('latin1', 0, 4) === 'RIFF' && d.toString('latin1', 8, 12) === 'WEBP')
      return webpSize(d);
    const head = d.toString('latin1', 0, 4);
    if (head === 'II*\0' || head === 'MM\0*') return tiffSize(d);
    if (d.toString('latin1', 4, 8) === 'ftyp') return avifSize(d);
  } catch (error) {
    if (error instanceof ProbeRefusal) throw error;
    throw invalid();
  }
  throw invalid();
}

/** What the probe needs of the `exif` package (the `parse` worker's entry, `tasks/src/upload-parse.ts`, passes `uploadExif`; this package does not depend on it). */
export interface UploadExifPort {
  /** The `exif_too_large` refusal text when a non-TIFF file's block is over the cap, else null. */
  oversized(data: Uint8Array): string | null;
  /** The upload's `exif_data`; never throws. */
  read(data: Uint8Array): Record<string, unknown>;
}

/**
 * The probe over the file header: size from the header, no decode. With an EXIF port the cap and the
 * bounded read run in this order (open and its bomb guard, the EXIF block's size, the PNG verify, the
 * dimension checks, then the read); without one `exif_data` is `{}`.
 */
export function headerProbeWith(exif?: UploadExifPort): UploadProbe {
  return {
    async headerSize(data, limits) {
      const [width, height] = headerDimensions(data);
      try {
        validateImageDimensions(width, height, limits);
      } catch (error) {
        if (error instanceof ImageSafetyError) {
          throw new ImageSafetyError(
            'refused_before_decoding',
            `The source image is refused before decoding: ${error.detail}`,
          );
        }
        throw error;
      }
      return { width, height };
    },
    async parse(data, limits) {
      const [width, height] = headerDimensions(data);
      // The order: open (its bomb guard: past twice the pixel limit, a decompression bomb), the EXIF block's size, the
      // PNG's chunk CRCs, the dimension checks, then the EXIF read.
      if (width * height > 2 * limits.maxPixels) throw new ProbeRefusal('decompression_bomb');
      const oversized = exif?.oversized(data);
      if (oversized) throw new ImageSafetyError('exif_too_large', oversized);
      if (data[0] === 0x89 && !pngIntact(data)) throw invalid();
      validateImageDimensions(width, height, limits);
      return { width, height, exif: exif ? exif.read(data) : {} };
    },
  };
}

export const headerProbe: UploadProbe = headerProbeWith();
