// SPDX-License-Identifier: Apache-2.0 AND MIT-CMU
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (c) 1997-2003 by Secret Labs AB.
// SPDX-FileCopyrightText: Copyright (c) 1995-1996 by Fredrik Lundh.
// SPDX-FileCopyrightText: Copyright (c) 1997-2006 by Secret Labs AB.  All rights reserved.
// SPDX-FileCopyrightText: Copyright (c) 1995-1997 by Fredrik Lundh
// SPDX-FileCopyrightText: Copyright © 1997-2011 by Secret Labs AB
// SPDX-FileCopyrightText: Copyright © 1995-2011 by Fredrik Lundh and contributors
// SPDX-FileCopyrightText: Copyright © 2010 by Jeffrey 'Alex' Clark and contributors
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Follows Pillow 13.0.0: src/PIL/JpegImagePlugin.py and TiffImagePlugin.py. The notices are in
// engine/notices/texts/pillow.
//
// Multi-picture (MPO) detection, after the rule of Pillow 13's JPEG plugin: a JPEG whose last APP2 `MPF\0` segment
// before SOS holds an MP index with NumberOfImages > 1 is MPO, unless an APP1 carries an Ultra HDR
// ` hdrgm:Version="`. The scorer skips both JPEG tests for an MPO. An index that cannot be read leaves the file a
// JPEG, so every branch below that answers `false` is such a fallback. The walk and the index parse read only inside
// the input: linear in its length, and the index is at most one segment (65,533 bytes).

const STANDALONE = new Set([0xffc8, 0xffd8, 0xffd9]);
for (let m = 0xffd0; m <= 0xffd7; m++) STANDALONE.add(m);
for (let m = 0xfff0; m <= 0xfffd; m++) STANDALONE.add(m);
const SOS = 0xffda;
const APP1 = 0xffe1;
const APP2 = 0xffe2;
const MPF = [0x4d, 0x50, 0x46, 0x00]; // "MPF\0"
const ULTRA_HDR = new TextEncoder().encode(' hdrgm:Version="');

const NUMBER_OF_IMAGES = 0xb001;
const MP_ENTRY = 0xb002;
/** TIFF type -> unit size (other types are skipped). */
const UNIT: Record<number, number> = {
  1: 1,
  2: 1,
  3: 2,
  4: 4,
  5: 8,
  6: 1,
  7: 1,
  8: 2,
  9: 4,
  10: 8,
  11: 4,
  12: 8,
  13: 4,
  16: 8,
};
/** The types whose first value is an integer, so it can count pictures; an index using another is unreadable. */
const INTEGER_TYPES = new Set([3, 4, 6, 8, 9, 13, 16]);
/** The types whose value is bytes (`struct.unpack_from` takes it). */
const BYTES_TYPES = new Set([1, 7]);

function startsWith(bytes: Uint8Array, at: number, prefix: ArrayLike<number>): boolean {
  if (at + prefix.length > bytes.length) return false;
  for (let i = 0; i < prefix.length; i++) if (bytes[at + i] !== prefix[i]) return false;
  return true;
}

function contains(bytes: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i + needle.length <= bytes.length; i++) {
    for (let j = 0; j < needle.length; j++) if (bytes[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/** True when these JPEG bytes are a multi-picture (MPO) file. */
export function isMultiPictureJpeg(bytes: Uint8Array): boolean {
  // the header walk: the first three bytes are FF D8 FF, then markers until SOS
  if (!startsWith(bytes, 0, [0xff, 0xd8, 0xff])) return false;
  let mp: Uint8Array | null = null;
  let ultraHdr = false;
  let pos = 3;
  let cur: number | undefined = 0xff;
  while (cur !== undefined) {
    if (cur !== 0xff) {
      cur = bytes[pos++]; // junk between markers
      continue;
    }
    if (pos >= bytes.length) break;
    const marker = 0xff00 | (bytes[pos++] as number);
    if (marker >= 0xffc0 && marker <= 0xfffe) {
      if (!STANDALONE.has(marker)) {
        if (pos + 2 > bytes.length) return false; // not a readable JPEG
        const body = Math.max(0, (((bytes[pos] as number) << 8) | (bytes[pos + 1] as number)) - 2);
        if (pos + 2 + body > bytes.length) return false;
        const segment = bytes.subarray(pos + 2, pos + 2 + body);
        if (marker === APP2 && startsWith(segment, 0, MPF)) mp = segment.subarray(4);
        else if (marker === APP1 && !ultraHdr && contains(segment, ULTRA_HDR)) ultraHdr = true;
        pos += 2 + body;
        if (marker === SOS) break;
      }
      cur = bytes[pos++];
    } else if (marker === 0xffff) {
      cur = 0xff; // fill byte
    } else if (marker === 0xff00) {
      cur = bytes[pos++];
    } else {
      return false; // no marker found: not a readable JPEG
    }
  }
  if (mp === null) return false;
  const count = mpImageCount(mp);
  return count !== null && count > 1 && !ultraHdr;
}

/** NumberOfImages (0xB001) once the entries parse, or null where the file stays a JPEG. */
export function mpImageCount(data: Uint8Array): number | null {
  if (data.length < 8) return null;
  const prefix = String.fromCharCode(...data.subarray(0, 4));
  if (!['MM\x00\x2a', 'II\x2a\x00', 'MM\x2a\x00', 'II\x00\x2a', 'MM\x00\x2b'].includes(prefix)) {
    return null; // not a TIFF header, or BigTIFF (`II+\0`), whose 16-byte header the 8 bytes cannot hold
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const little = prefix.startsWith('II');
  // the entries are big-endian only for a header starting MM\0* (`_getmp`'s own check)
  const entriesLittle = prefix !== 'MM\x00\x2a';
  const next = view.getUint32(4, little);

  // ImageFileDirectory_v2.load: a short read ends the walk and keeps the tags read so far
  const tags = new Map<number, { type: number; at: number; size: number }>();
  if (next + 2 <= data.length) {
    const tagCount = view.getUint16(next, little);
    let total = 0;
    for (let i = 0; i < tagCount; i++) {
      const p = next + 2 + 12 * i;
      if (p + 12 > data.length) break;
      const tag = view.getUint16(p, little);
      const type = view.getUint16(p + 2, little);
      const count = view.getUint32(p + 4, little);
      if (tags.has(tag)) continue;
      const unit = UNIT[type];
      if (unit === undefined) continue;
      const size = count * unit;
      let at = p + 8;
      if (size > 4) {
        total += size;
        if (total > data.length) continue; // "Tag data larger than file"
        at = view.getUint32(p + 8, little);
        if (at + size > data.length) break; // a truncated read ends the walk
      }
      if (size === 0) continue;
      tags.set(tag, { type, at, size });
    }
  }

  const quant = tags.get(NUMBER_OF_IMAGES);
  const entries = tags.get(MP_ENTRY);
  if (!quant || !entries) return null;
  if (!INTEGER_TYPES.has(quant.type)) return null; // range() of bytes, str, a rational or a float
  const n = firstInteger(view, quant.type, quant.at, little);
  if (n <= 0) return n; // range() is empty: the entries are not read
  if (!BYTES_TYPES.has(entries.type)) return null;
  for (let e = 0; e < n; e++) {
    const off = 16 * e;
    if (off + 16 > entries.size) return null; // struct.error: "bad MP Entry"
    const attribute = view.getUint32(entries.at + off, entriesLittle);
    if (((attribute >>> 24) & 7) !== 0) return null; // "unsupported picture format in MPO"
  }
  return n;
}

function firstInteger(view: DataView, type: number, at: number, little: boolean): number {
  switch (type) {
    case 3:
      return view.getUint16(at, little);
    case 6:
      return view.getInt8(at);
    case 8:
      return view.getInt16(at, little);
    case 9:
      return view.getInt32(at, little);
    case 16:
      // only n > 1 and the entry walk matter; the walk ends within 4,096 entries
      return Number(view.getBigUint64(at, little));
    default: // 4 LONG, 13 IFD
      return view.getUint32(at, little);
  }
}
