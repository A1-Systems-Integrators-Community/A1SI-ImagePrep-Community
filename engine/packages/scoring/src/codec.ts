// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The decoder and JPEG encoder the scorer uses, behind a seam. `sharpCodec` reads the stored
// values (no orientation, no colour conversion unless the scorer asks for sRGB), which `pixels`'
// `decode` does not offer; it takes `pixels`' guards first: `probe` (the loader allow-list of `configureSharp`, the
// magic bytes, a polyglot refused, size and dimension limits before decoding) and `validIcc` (a profile reaches lcms
// only when it is sound; otherwise the image counts as untagged, as `pixels` ignores it).
//
// Every mode but RGB, RGBA and L is converted to RGB before scoring, and a converted image loses its format (not its
// EXIF). So for such an image the JPEG tests are skipped and the EXIF test takes the non-JPEG branch: `format` is
// 'other', and a TIFF then has no EXIF block. A CMYK image is converted with the plain formula (`pixels`' `cmykToRgb`)
// and its embedded profile is not used: only an RGB image's profile is read for the sRGB copy.
//
// A multi-picture JPEG (an MPF index of two or more pictures: `mpf.ts`) is format 'mpo': both JPEG tests are
// skipped for it, and the EXIF test counts it with JPEG.
import { containerExif } from '@imageprep/exif';
import { cmykToRgb, configureSharp, DECODE_FAIL_ON, probe, validIcc } from '@imageprep/pixels';
import sharp from 'sharp';
import { isMultiPictureJpeg } from './mpf.js';

export type ImageFormat = 'jpeg' | 'mpo' | 'png' | 'webp' | 'avif' | 'tiff' | 'other';

/** 8-bit interleaved pixels: grey (1 channel) or RGB (3). Alpha is dropped: no scoring test reads it. */
export interface PixelImage {
  width: number;
  height: number;
  channels: 1 | 3;
  data: Uint8Array;
}

export interface DecodedImage extends PixelImage {
  /** The format as the scorer sees it: 'other' when the mode conversion dropped it. */
  format: ImageFormat;
  /** The file's EXIF block as the container stores it (a TIFF's is the whole file), or null. */
  exif: Uint8Array | null;
  /** True when the file embeds an ICC profile and the image is RGB: the pixel tests then read an sRGB copy. */
  tagged: boolean;
  /** The pixels as sRGB through the embedded profile (the same image when untagged). */
  toSrgb(): Promise<PixelImage>;
}

export interface Codec {
  /** Decode with no colour conversion: the stored values. */
  decode(bytes: Uint8Array): Promise<DecodedImage>;
  /** Encode as JPEG at `quality`, subsampled 4:2:0 or 4:4:4. */
  encodeJpeg(
    image: PixelImage,
    quality: number,
    subsampling: '4:2:0' | '4:4:4',
  ): Promise<Uint8Array>;
  /** Decode JPEG bytes (made by `encodeJpeg`) to pixels. */
  decodeJpeg(bytes: Uint8Array): Promise<PixelImage>;
}

/** The modes scored as they are; any other is converted to RGB, which drops the format. */
const PILLOW_UNCONVERTED = new Set(['RGB', 'RGBA', 'L']);

export const sharpCodec: Codec = {
  async decode(bytes) {
    const header = await probe(bytes); // configures sharp (allow-list, no cache) first
    const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const meta = await sharp(input, { failOn: DECODE_FAIL_ON }).metadata();
    const formatKept = PILLOW_UNCONVERTED.has(header.mode);
    const format: ImageFormat = !formatKept
      ? 'other'
      : header.format === 'jpeg' && isMultiPictureJpeg(bytes)
        ? 'mpo'
        : header.format;
    // the container's own block, not libvips' (a JPEG's APP1 segments are joined); a TIFF's is the file
    const exif: Uint8Array | null =
      header.format === 'tiff' ? (formatKept ? bytes : null) : containerExif(bytes, header.format);
    if (header.mode === 'CMYK') {
      const out = await sharp(input, { failOn: DECODE_FAIL_ON })
        .keepIccProfile()
        .pipelineColourspace('cmyk')
        .toColourspace('cmyk')
        .raw()
        .toBuffer({ resolveWithObject: true });
      const data = new Uint8Array(out.data.buffer, out.data.byteOffset, out.data.byteLength);
      const rgb: PixelImage = {
        width: out.info.width,
        height: out.info.height,
        channels: 3,
        data: cmykToRgb(data, out.info.width, out.info.height),
      };
      return { ...rgb, format, exif, tagged: false, toSrgb: async () => rgb };
    }
    const raw = async (convert: boolean): Promise<PixelImage> => {
      let image = sharp(input, { failOn: DECODE_FAIL_ON });
      if (!convert) image = image.keepIccProfile();
      // grey stays grey; everything else is RGB without alpha (dropped, not flattened)
      const space = String(meta.space);
      const grey =
        space === 'b-w' || space === 'grey16' || meta.channels === 1 || meta.channels === 2;
      image = image.removeAlpha().toColourspace(grey ? 'b-w' : 'srgb');
      const out = await image.raw({ depth: 'uchar' }).toBuffer({ resolveWithObject: true });
      return {
        width: out.info.width,
        height: out.info.height,
        channels: out.info.channels === 1 ? 1 : 3,
        data: new Uint8Array(out.data.buffer, out.data.byteOffset, out.data.byteLength),
      };
    };
    const pixels = await raw(false);
    const tagged = header.icc !== null && validIcc(header.icc) && pixels.channels === 3;
    return {
      ...pixels,
      format,
      exif,
      tagged,
      toSrgb: async () => (tagged ? raw(true) : pixels),
    };
  },

  async encodeJpeg(image, quality, subsampling) {
    configureSharp();
    const out = await sharp(
      Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength),
      {
        raw: { width: image.width, height: image.height, channels: image.channels },
      },
    )
      .jpeg({ quality, chromaSubsampling: subsampling, mozjpeg: false, optimiseCoding: false })
      .toBuffer();
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  },

  async decodeJpeg(bytes) {
    configureSharp();
    const out = await sharp(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
      failOn: DECODE_FAIL_ON,
    })
      .keepIccProfile()
      .raw({ depth: 'uchar' })
      .toBuffer({ resolveWithObject: true });
    return {
      width: out.info.width,
      height: out.info.height,
      channels: out.info.channels === 1 ? 1 : 3,
      data: new Uint8Array(out.data.buffer, out.data.byteOffset, out.data.byteLength),
    };
  },
};
