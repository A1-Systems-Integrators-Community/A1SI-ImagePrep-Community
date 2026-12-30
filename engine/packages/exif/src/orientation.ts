// SPDX-License-Identifier: Apache-2.0 AND MIT-CMU
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (c) 1997-2009 by Secret Labs AB.  All rights reserved.
// SPDX-FileCopyrightText: Copyright (c) 1995-2009 by Fredrik Lundh.
// SPDX-FileCopyrightText: Copyright (c) 1997-2006 by Secret Labs AB.  All rights reserved.
// SPDX-FileCopyrightText: Copyright (c) 1995-1997 by Fredrik Lundh
// SPDX-FileCopyrightText: Copyright © 1997-2011 by Secret Labs AB
// SPDX-FileCopyrightText: Copyright © 1995-2011 by Fredrik Lundh and contributors
// SPDX-FileCopyrightText: Copyright © 2010 by Jeffrey 'Alex' Clark and contributors
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Follows Pillow 13.0.0: src/PIL/Image.py (`getexif`) and TiffImagePlugin.py. The notices are in
// engine/notices/texts/pillow.
//
// The source orientation (tag 0x0112). It is looked for in three places: the EXIF block, a PNG's
// "Raw profile type exif" text (ImageMagick) when there is no EXIF, and XMP's `tiff:Orientation` when the EXIF has no
// Orientation tag. libvips reads only the first, so a source whose orientation is in XMP or a raw profile would not
// be turned: this reader follows Pillow's rules for JPEG, PNG and WebP. A TIFF is turned as it is loaded
// and an AVIF by its own transforms, so those keep the decoder's answer (null here).
import { jpegMetadata } from './jpeg.js';
import { pngMetadata, type PngInfoValue } from './png.js';
import { webpMetadata } from './webp.js';
import { containerOf } from './containers.js';

class Unreadable extends Error {}

const PREFIXES = ['MM\0*', 'II*\0', 'MM*\0', 'II\0*', 'MM\0+', 'II+\0'];
// TIFF types: bytes a value
const UNIT: ReadonlyMap<number, number> = new Map([
  [1, 1],
  [2, 1],
  [3, 2],
  [4, 4],
  [5, 8],
  [6, 1],
  [7, 1],
  [8, 2],
  [9, 4],
  [10, 8],
  [11, 4],
  [12, 8],
  [13, 4],
  [16, 8],
]);

interface Entry {
  type: number;
  data: Uint8Array;
}

/** `re.sub(b"^(Exif\0\0){1,2}", b"", data)`. */
function stripHeaders(data: Uint8Array): Uint8Array {
  let at = 0;
  for (let n = 0; n < 2; n++) {
    if (
      data.length - at >= 6 &&
      Buffer.from(data.subarray(at, at + 6)).toString('latin1') === 'Exif\0\0'
    )
      at += 6;
    else break;
  }
  return data.subarray(at);
}

/**
 * Reads the 0th IFD, keeping only the Orientation entry: null when the
 * block holds none. Throws `Unreadable` for a header that is refused, which the caller reads as 1.
 */
function orientationEntry(block: Uint8Array): Entry | null {
  const data = stripHeaders(block);
  if (data.length === 0) return null;
  const head = Buffer.from(data.subarray(0, 8));
  if (!PREFIXES.includes(head.subarray(0, 4).toString('latin1'))) throw new Unreadable();
  if (head[2] === 0x2b || head.length < 8) throw new Unreadable(); // BigTIFF's header is longer than what is read
  const little = head.subarray(0, 2).toString('latin1') === 'II';
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const next = view.getUint32(4, little);
  const limit = data.length;
  if (next + 2 > limit) return null; // no count to read: no tags
  const count = view.getUint16(next, little);
  let totalSize = 0;
  const seen = new Set<number>();
  for (let i = 0; i < count; i++) {
    const at = next + 2 + 12 * i;
    if (at + 12 > limit) return null; // truncated: the tags read so far, and Orientation was not among them
    const tag = view.getUint16(at, little);
    const type = view.getUint16(at + 2, little);
    const n = view.getUint32(at + 4, little);
    if (seen.has(tag)) continue;
    const unit = UNIT.get(type);
    if (unit === undefined) continue;
    const size = n * unit;
    let value: Uint8Array;
    if (size > 4) {
      const offset = view.getUint32(at + 8, little);
      totalSize += size;
      if (totalSize > limit) continue;
      if (offset + size > limit) return null; // a value past the block stops the whole IFD here
      value = data.subarray(offset, offset + size);
    } else value = data.subarray(at + 8, at + 8 + size);
    if (value.length === 0) continue;
    seen.add(tag);
    if (tag === 274) return { type, data: value };
  }
  return null;
}

/** The value of an Orientation entry, if it is an integer (SHORT, LONG and the signed and IFD types). */
function entryValue(entry: Entry, little: boolean): number | null {
  const v = new DataView(entry.data.buffer, entry.data.byteOffset, entry.data.byteLength);
  switch (entry.type) {
    case 3:
      return v.getUint16(0, little);
    case 4:
    case 13:
      return v.getUint32(0, little);
    case 6:
      return v.getInt8(0);
    case 8:
      return v.getInt16(0, little);
    case 9:
      return v.getInt32(0, little);
    case 16: {
      const big = v.getBigUint64(0, little);
      return big <= 8n ? Number(big) : 9;
    }
    default:
      return null; // bytes, text, rationals and floats are not an int
  }
}

/** `bytes.fromhex`: pairs of hex digits, ASCII whitespace allowed between pairs only. */
function fromHex(text: string): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < text.length) {
    if (' \t\n\r\v\f'.includes(text[i]!)) {
      i += 1;
      continue;
    }
    const pair = text.slice(i, i + 2);
    if (!/^[0-9a-fA-F]{2}$/.test(pair)) throw new Unreadable();
    out.push(parseInt(pair, 16));
    i += 2;
  }
  return Uint8Array.from(out);
}

function xmpOrientation(text: string | null, bytes: Uint8Array | null): number | null {
  const source = text || (bytes && bytes.length ? Buffer.from(bytes).toString('latin1') : null);
  if (!source) return null;
  const match = /tiff:Orientation(="|>)([0-9])/.exec(source);
  return match ? Number(match[2]) : null;
}

interface Sources {
  exif: PngInfoValue | null;
  rawProfile: string | null;
  xmpText: string | null;
  xmp: Uint8Array | null;
}

function sourcesOf(data: Uint8Array): Sources | null {
  switch (containerOf(data)) {
    case 'jpeg': {
      const m = jpegMetadata(data);
      return { exif: m.exif, rawProfile: null, xmpText: null, xmp: m.xmp };
    }
    case 'png':
      return pngMetadata(data, true);
    case 'webp': {
      const m = webpMetadata(data);
      return { exif: m.exif, rawProfile: null, xmpText: null, xmp: m.xmp };
    }
    default:
      return null;
  }
}

/**
 * The orientation of a JPEG, PNG or WebP: 1 to 8 from the EXIF block, a PNG's raw profile or
 * XMP; 1 when it has none, an unreadable one or one outside 1 to 8. Null for another format (the decoder's answer
 * stands). Bounded: one IFD, at most 65,535 entries of 12 bytes each, each value read in place.
 */
export function sourceOrientation(data: Uint8Array): number | null {
  const found = sourcesOf(data);
  if (found === null) return null;
  let value: number | null = null;
  try {
    let exif: PngInfoValue | null = found.exif;
    if (exif === null && found.rawProfile !== null) {
      exif = fromHex(found.rawProfile.split('\n').slice(3).join(''));
    }
    let present = false;
    if (exif !== null) {
      if (typeof exif === 'string') throw new Unreadable(); // text where bytes are needed: unreadable
      const entry = orientationEntry(exif);
      if (entry) {
        present = true;
        const little = Buffer.from(stripHeaders(exif).subarray(0, 2)).toString('latin1') === 'II';
        value = entryValue(entry, little);
      }
    }
    if (!present) value = xmpOrientation(found.xmpText, found.xmp);
  } catch (error) {
    if (error instanceof Unreadable) return 1;
    throw error;
  }
  return value !== null && Number.isInteger(value) && value >= 1 && value <= 8 ? value : 1;
}
