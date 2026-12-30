// SPDX-License-Identifier: Apache-2.0 AND MIT-CMU
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (c) 1997-2003 by Secret Labs AB.
// SPDX-FileCopyrightText: Copyright (c) 1995-1996 by Fredrik Lundh.
// SPDX-FileCopyrightText: Copyright © 1997-2011 by Secret Labs AB
// SPDX-FileCopyrightText: Copyright © 1995-2011 by Fredrik Lundh and contributors
// SPDX-FileCopyrightText: Copyright © 2010 by Jeffrey 'Alex' Clark and contributors
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Follows Pillow 13.0.0: src/PIL/JpegImagePlugin.py. The notices are in engine/notices/texts/pillow.
//
// JPEG: the metadata read from the header (EXIF APP1 segments, joined; XMP).

const EXIF_ID = [0x45, 0x78, 0x69, 0x66, 0, 0]; // Exif\0\0
const XMP_ID = new TextEncoder().encode('http://ns.adobe.com/xap/1.0/\0');

function startsWith(data: Uint8Array, at: number, prefix: ArrayLike<number>): boolean {
  if (at + prefix.length > data.length) return false;
  for (let i = 0; i < prefix.length; i++) if (data[at + i] !== prefix[i]) return false;
  return true;
}

export interface JpegMetadata {
  /** The EXIF block: the first EXIF APP1 segment's body, then each later one's without its header. */
  exif: Uint8Array | null;
  /** The XMP: the last XMP APP1 segment's packet. */
  xmp: Uint8Array | null;
}

/**
 * The metadata before the start of scan. The walk (after Pillow's JPEG opener): fill bytes and escaped
 * `FF 00` are skipped, RST, SOI and EOI markers have no length, every other marker from C0 to FE has one; it stops at
 * SOS, at a marker below C0 or at a segment past the end. Linear in the file's length.
 */
export function jpegMetadata(data: Uint8Array): JpegMetadata {
  const exifParts: Uint8Array[] = [];
  let xmp: Uint8Array | null = null;
  let at = 2;
  while (at < data.length) {
    if (data[at] !== 0xff) {
      at += 1; // junk between segments
      continue;
    }
    if (at + 1 >= data.length) break;
    const marker = data[at + 1]!;
    if (marker === 0xff) {
      at += 1; // fill byte
      continue;
    }
    if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd9)) {
      at += 2;
      continue;
    }
    if (marker < 0xc0 || marker === 0xda) break; // no known marker, or the start of scan
    if (at + 4 > data.length) break;
    const length = (data[at + 2]! << 8) | data[at + 3]!;
    const end = at + 2 + length;
    if (length < 2 || end > data.length) break;
    if (marker === 0xe1) {
      if (startsWith(data, at + 4, EXIF_ID)) {
        exifParts.push(data.subarray(exifParts.length ? at + 10 : at + 4, end));
      } else if (startsWith(data, at + 4, XMP_ID)) {
        xmp = data.subarray(at + 4 + XMP_ID.length, end);
      }
    }
    at = end;
  }
  let exif: Uint8Array | null = null;
  if (exifParts.length === 1) exif = exifParts[0]!;
  else if (exifParts.length > 1) {
    let total = 0;
    for (const p of exifParts) total += p.length;
    exif = new Uint8Array(total);
    let o = 0;
    for (const p of exifParts) {
      exif.set(p, o);
      o += p.length;
    }
  }
  return { exif, xmp };
}
