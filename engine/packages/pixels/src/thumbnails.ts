// SPDX-License-Identifier: Apache-2.0 AND MIT-CMU
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (c) 1997-2009 by Secret Labs AB.  All rights reserved.
// SPDX-FileCopyrightText: Copyright (c) 1995-2009 by Fredrik Lundh.
// SPDX-FileCopyrightText: Copyright © 1997-2011 by Secret Labs AB
// SPDX-FileCopyrightText: Copyright © 1995-2011 by Fredrik Lundh and contributors
// SPDX-FileCopyrightText: Copyright © 2010 by Jeffrey 'Alex' Clark and contributors
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `thumbnailSize` is ported from Pillow 13.0.0: src/PIL/Image.py (`thumbnail`). The notices are in
// engine/notices/texts/pillow.
//
// Thumbnails (`generate_thumbnails`): 96, 200 and 400 px bounding boxes, upright, WebP at quality 80, never enlarged.
// From a stored file the decoder shrinks while it reads (JPEG shrink-on-load, `sequentialRead`), so a 48 MP photo is
// never held at full size; a source libvips cannot turn straight into sRGB (CMYK, 16-bit) goes through `decode`.
import type { Raster } from './types.js';
import { decode, openChecked, probe } from './decode.js';
import { iccDescription } from './color.js';
import { sharpOf } from './raster.js';

export const THUMBNAIL_SIZES: readonly number[] = [96, 200, 400];
export const THUMBNAIL_QUALITY = 80;

export interface Thumbnail {
  size: number;
  width: number;
  height: number;
  bytes: Uint8Array;
}

/**
 * The thumbnail size for a `size` x `boxHeight` box (square by default): the box is never exceeded and
 * never enlarged into.
 */
export function thumbnailSize(
  width: number,
  height: number,
  size: number,
  boxHeight: number = size,
): [number, number] {
  if (size >= width && boxHeight >= height) return [width, height];
  const aspect = width / height;
  const round = (n: number, key: (m: number) => number) => {
    const lo = Math.floor(n);
    const hi = Math.ceil(n);
    return Math.max(key(lo) <= key(hi) ? lo : hi, 1);
  };
  let x = size;
  let y = boxHeight;
  if (x / y >= aspect) {
    x = round(y * aspect, (n) => Math.abs(aspect - n / y));
  } else {
    y = round(x / aspect, (n) => (n === 0 ? 0 : Math.abs(aspect - x / n)));
  }
  return [x, y];
}

/** The three thumbnails of an upright raster (an image already decoded). */
export async function thumbnailsFromRaster(
  r: Raster,
  sizes: readonly number[] = THUMBNAIL_SIZES,
): Promise<Thumbnail[]> {
  const out: Thumbnail[] = [];
  for (const size of sizes) {
    const [w, h] = thumbnailSize(r.width, r.height, size);
    const { data, info } = await sharpOf(r)
      .resize(w, h, { fit: 'fill', kernel: 'lanczos3' })
      .webp({ quality: THUMBNAIL_QUALITY, effort: 4 })
      .toBuffer({ resolveWithObject: true });
    out.push({ size, width: info.width, height: info.height, bytes: new Uint8Array(data) });
  }
  return out;
}

/** Thumbnails of a stored file, turned upright (the WebP keeps no EXIF), refused before decoding past the limits. */
export async function thumbnailsFromFile(
  input: Uint8Array,
  sizes: readonly number[] = THUMBNAIL_SIZES,
): Promise<Thumbnail[]> {
  const p = await probe(input);
  // a profile libvips would hand to lcms without our validation goes through `decode`, which ignores it
  const direct =
    p.bitDepth === 8 &&
    p.orientation === p.decoderOrientation && // libvips' `autoOrient` reads the EXIF only
    p.mode !== 'CMYK' &&
    p.mode !== 'F' &&
    (!p.icc || iccDescription(p.icc) !== null);
  if (!direct) return thumbnailsFromRaster((await decode(input)).raster, sizes);
  const turned = p.orientation >= 5;
  const upright: [number, number] = turned ? [p.height, p.width] : [p.width, p.height];
  const out: Thumbnail[] = [];
  for (const size of sizes) {
    const [w, h] = thumbnailSize(upright[0], upright[1], size);
    const { data, info } = await openChecked(input)
      .autoOrient()
      .toColorspace('srgb')
      .resize(w, h, { fit: 'fill', kernel: 'lanczos3' })
      .webp({ quality: THUMBNAIL_QUALITY, effort: 4 })
      .toBuffer({ resolveWithObject: true });
    out.push({ size, width: info.width, height: info.height, bytes: new Uint8Array(data) });
  }
  return out;
}
