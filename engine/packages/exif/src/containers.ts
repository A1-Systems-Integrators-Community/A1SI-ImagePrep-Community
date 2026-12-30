// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Where each container keeps its EXIF block.
import { avifExif, isIsobmff } from './avif.js';
import { jpegMetadata } from './jpeg.js';
import { isPng, pngMetadata } from './png.js';
import { headersLength, readExif, tiffEndian, withoutHeaders } from './reader.js';
import { storedExif, type StoredValue } from './stored.js';
import { isWebp, webpMetadata } from './webp.js';

/** A non-TIFF upload whose EXIF block, without its headers, is longer than this is refused (`exif_too_large`). */
export const EXIF_MAX_BYTES = 256 * 1024;

export type ContainerFormat = 'jpeg' | 'png' | 'webp' | 'avif' | 'tiff';

/** The container by its magic bytes (the formats the app decodes). */
export function containerOf(data: Uint8Array): ContainerFormat | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpeg';
  if (isPng(data)) return 'png';
  if (isWebp(data)) return 'webp';
  if (tiffEndian(data) !== null) return 'tiff';
  if (isIsobmff(data)) return 'avif';
  return null;
}

/** The container's EXIF block, when it is bytes (a PNG's zTXt or iTXt named `exif` is text, which nothing reads). */
export function containerExif(data: Uint8Array, format: ContainerFormat): Uint8Array | null {
  switch (format) {
    case 'jpeg':
      return jpegMetadata(data).exif;
    case 'png': {
      const found = pngMetadata(data).exif;
      return found instanceof Uint8Array ? found : null;
    }
    case 'webp':
      return webpMetadata(data).exif;
    case 'avif':
      return avifExif(data);
    default:
      return null;
  }
}

/** A number with a comma between each group of three digits. */
const thousands = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** A non-TIFF block over the cap (`exif_too_large`); `length` is measured without the `Exif\0\0` headers. */
export class ExifTooLarge extends Error {
  override name = 'ExifTooLarge';
  constructor(
    readonly length: number,
    readonly maxBytes: number,
  ) {
    super(
      `The image's EXIF metadata (${thousands(length)} bytes) is larger than the ` +
        `${Math.floor(maxBytes / 1024)} KiB allowed.`,
    );
  }
}

/**
 * `exif_block`: the file itself for a TIFF, else the block its container holds (a JPEG's APP1 segments joined, a
 * PNG's eXIf before the image data, a WebP's or AVIF's EXIF) without its `Exif\0\0` headers; empty when there is none.
 * With `maxBytes`, a non-TIFF block longer than that throws `ExifTooLarge`.
 */
export function exifBlock(data: Uint8Array, maxBytes?: number): Uint8Array {
  const format = containerOf(data);
  if (format === null) return new Uint8Array(0);
  if (format === 'tiff') return data;
  const found = containerExif(data, format);
  if (!found) return new Uint8Array(0);
  if (maxBytes !== undefined) {
    const length = found.length - headersLength(found);
    if (length > maxBytes) throw new ExifTooLarge(length, maxBytes);
  }
  return withoutHeaders(found);
}

/** `exif_data` for a file: the bounded read of its block in the stored shape (an upload's, or an output's). */
export function fileExif(data: Uint8Array, maxBytes?: number): Record<string, StoredValue> {
  return storedExif(readExif(exifBlock(data, maxBytes)));
}

/** What the upload probe asks of EXIF: the cap's refusal, checked before the rest of the parse, then the read. */
export interface UploadExif {
  /** The refusal text (`exif_too_large`) when a non-TIFF file's block is over `EXIF_MAX_BYTES`, else null. */
  oversized(data: Uint8Array): string | null;
  /** `exif_data` for an accepted upload; `{}` when it cannot be read. */
  read(data: Uint8Array): Record<string, StoredValue>;
}

export const uploadExif: UploadExif = {
  oversized(data) {
    try {
      exifBlock(data, EXIF_MAX_BYTES);
      return null;
    } catch (error) {
      return error instanceof ExifTooLarge ? error.message : null;
    }
  },
  read(data) {
    try {
      return fileExif(data, EXIF_MAX_BYTES);
    } catch {
      return {};
    }
  },
};
