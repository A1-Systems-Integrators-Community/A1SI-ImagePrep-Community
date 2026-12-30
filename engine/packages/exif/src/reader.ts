// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The bounded EXIF reader. It reads the 0th, Exif and GPS IFDs and the thumbnail's 1st IFD,
// each offset at most once, and gives up on anything larger than a real camera writes:
//
// - an IFD claiming more than `MAX_ENTRIES` entries: the whole block reads as empty;
// - a tag its IFD does not define: skipped without reading its data; a tag repeated in one IFD: the first one wins;
// - FLOAT and DOUBLE values, unknown types and zero counts: skipped;
// - ASCII, UTF-8 and UNDEFINED values longer than `MAX_TEXT_BYTES`, number or rational arrays longer than
//   `MAX_VALUES`: skipped;
// - an offset outside the block, or data that runs past its end: that tag is skipped.
//
// So the work is bounded by the block's structure, not its size: four IFDs (depth two: the 0th IFD's pointers and its
// next IFD, never followed further), at most 1,024 entries each, at most 512 bytes read per value. The Interop IFD,
// SubIFDs, maker-note contents and any IFD after the 1st are never read. Values come back as `LooseValue`, which the
// stored shape is defined on.
import { TAG, TAGS, TYPE, type IfdName } from './tags.js';

export const MAX_ENTRIES = 1024;
export const MAX_TEXT_BYTES = 512;
export const MAX_VALUES = 16;

/** The IFDs the reader reads. */
export type ReadIfd = Exclude<IfdName, 'Interop'>;

/**
 * A tag's value: an int, a tuple of them (a JSON array), a rational `[n, d]` or a tuple of those, or bytes
 * (text without its NUL terminator, or UNDEFINED data).
 */
export type LooseValue = number | Uint8Array | readonly LooseValue[];

export interface ExifRead {
  /** IFD name to `{tag: value}`, in the order the entries came. */
  readonly ifds: Partial<Record<ReadIfd, ReadonlyMap<number, LooseValue>>>;
  /** The TIFF type of each value kept. */
  readonly types: Partial<Record<ReadIfd, ReadonlyMap<number, number>>>;
  /** Every known tag id each IFD lists, kept or not (the scorer counts them). */
  readonly tags: Partial<Record<ReadIfd, ReadonlySet<number>>>;
  /** The 1st IFD points at thumbnail bytes inside the block. */
  readonly hasThumbnail: boolean;
  /** A TIFF header and a readable 0th IFD. */
  readonly valid: boolean;
}

export const EMPTY_EXIF: ExifRead = Object.freeze({
  ifds: {},
  types: {},
  tags: {},
  hasThumbnail: false,
  valid: false,
});

// type -> bytes per value, for the types the reader keeps (FLOAT and DOUBLE are left out)
const SIZES: ReadonlyMap<number, number> = new Map([
  [TYPE.BYTE, 1],
  [TYPE.ASCII, 1],
  [TYPE.SHORT, 2],
  [TYPE.LONG, 4],
  [TYPE.RATIONAL, 8],
  [TYPE.SBYTE, 1],
  [TYPE.UNDEFINED, 1],
  [TYPE.SSHORT, 2],
  [TYPE.SLONG, 4],
  [TYPE.SRATIONAL, 8],
  [TYPE.IFD, 4],
  [TYPE.UTF8, 1],
]);

const EXIF_HEADER = [0x45, 0x78, 0x69, 0x66, 0, 0];

class Refused extends Error {}

/** How many bytes of up to two leading `Exif\0\0` headers `data` starts with. */
export function headersLength(data: Uint8Array): number {
  let length = 0;
  for (let n = 0; n < 2; n++) {
    if (data.length - length < 6) break;
    if (!EXIF_HEADER.every((b, k) => data[length + k] === b)) break;
    length += 6;
  }
  return length;
}

/** The TIFF structure: `data` without its leading `Exif\0\0` headers (a view, not a copy). */
export function withoutHeaders(data: Uint8Array): Uint8Array {
  return data.subarray(headersLength(data));
}

/** Big- (`MM`) or little-endian (`II`) TIFF header; null for anything else. */
export function tiffEndian(block: Uint8Array): 'II' | 'MM' | null {
  if (block.length < 4) return null;
  if (block[0] === 0x49 && block[1] === 0x49 && block[2] === 0x2a && block[3] === 0) return 'II';
  if (block[0] === 0x4d && block[1] === 0x4d && block[2] === 0 && block[3] === 0x2a) return 'MM';
  return null;
}

interface Ifd {
  values: Map<number, LooseValue>;
  types: Map<number, number>;
  tags: Set<number>;
  next: number;
}

class Reader {
  private readonly view: DataView;
  private readonly seen = new Set<number>();

  constructor(
    private readonly block: Uint8Array,
    private readonly little: boolean,
  ) {
    this.view = new DataView(block.buffer, block.byteOffset, block.byteLength);
  }

  u32(at: number): number {
    return this.view.getUint32(at, this.little);
  }

  ifd(offset: LooseValue | undefined, name: ReadIfd): Ifd | null {
    const block = this.block;
    // only an integer is followed: a pointer read as a tuple or bytes is not
    if (typeof offset !== 'number' || offset < 8 || this.seen.has(offset)) return null;
    if (offset + 2 > block.length) return null;
    this.seen.add(offset);
    const count = this.view.getUint16(offset, this.little);
    if (count > MAX_ENTRIES) throw new Refused();
    const known = TAGS[name];
    const values = new Map<number, LooseValue>();
    const types = new Map<number, number>();
    const tags = new Set<number>();
    const start = offset + 2;
    // a truncated IFD: the entries that are there
    const fits = Math.min(count, Math.floor((block.length - start) / 12));
    for (let i = 0; i < fits; i++) {
      const entry = start + 12 * i;
      const tag = this.view.getUint16(entry, this.little);
      const kind = this.view.getUint16(entry + 2, this.little);
      const number = this.u32(entry + 4);
      if (!known.has(tag) || tags.has(tag)) continue;
      tags.add(tag);
      const value = this.value(kind, number, entry + 8);
      if (value !== null) {
        values.set(tag, value);
        types.set(tag, kind);
      }
    }
    const end = start + 12 * count;
    const next = fits === count && end + 4 <= block.length ? this.u32(end) : 0;
    return { values, types, tags, next };
  }

  private value(kind: number, number: number, fieldAt: number): LooseValue | null {
    const size = SIZES.get(kind);
    if (size === undefined || number === 0) return null;
    const textual = kind === TYPE.ASCII || kind === TYPE.UTF8 || kind === TYPE.UNDEFINED;
    if (textual ? number > MAX_TEXT_BYTES : number > MAX_VALUES) return null;
    const length = size * number;
    const at = length <= 4 ? fieldAt : this.u32(fieldAt);
    if (at + length > this.block.length) return null;
    if (kind === TYPE.ASCII || kind === TYPE.UTF8) {
      const end = this.block[at + length - 1] === 0 ? at + length - 1 : at + length;
      return this.block.slice(at, end);
    }
    if (kind === TYPE.UNDEFINED) return this.block.slice(at, at + length);
    const v = this.view;
    const le = this.little;
    if (kind === TYPE.RATIONAL || kind === TYPE.SRATIONAL) {
      const pairs: LooseValue[] = [];
      for (let i = 0; i < number; i++) {
        const p = at + 8 * i;
        pairs.push(
          kind === TYPE.RATIONAL
            ? [v.getUint32(p, le), v.getUint32(p + 4, le)]
            : [v.getInt32(p, le), v.getInt32(p + 4, le)],
        );
      }
      return number === 1 ? pairs[0]! : pairs;
    }
    const numbers: number[] = [];
    for (let i = 0; i < number; i++) {
      const p = at + size * i;
      switch (kind) {
        case TYPE.BYTE:
          numbers.push(v.getUint8(p));
          break;
        case TYPE.SBYTE:
          numbers.push(v.getInt8(p));
          break;
        case TYPE.SHORT:
          numbers.push(v.getUint16(p, le));
          break;
        case TYPE.SSHORT:
          numbers.push(v.getInt16(p, le));
          break;
        case TYPE.SLONG:
          numbers.push(v.getInt32(p, le));
          break;
        default: // LONG and IFD
          numbers.push(v.getUint32(p, le));
      }
    }
    return number === 1 ? numbers[0]! : numbers;
  }
}

function read(data: Uint8Array): ExifRead {
  const block = withoutHeaders(data);
  const endian = tiffEndian(block);
  if (endian === null || block.length < 8) return EMPTY_EXIF;
  const reader = new Reader(block, endian === 'II');
  const zeroth = reader.ifd(reader.u32(4), '0th');
  if (zeroth === null) return EMPTY_EXIF;
  const found: Partial<Record<ReadIfd, Ifd>> = { '0th': zeroth };
  for (const [name, pointer] of [
    ['Exif', TAG.EXIF_POINTER],
    ['GPS', TAG.GPS_POINTER],
  ] as const) {
    const ifd = reader.ifd(zeroth.values.get(pointer), name);
    if (ifd) found[name] = ifd;
  }
  if (zeroth.next) {
    const first = reader.ifd(zeroth.next, '1st');
    if (first) found['1st'] = first;
  }
  const thumbnail = found['1st']?.values;
  const start = thumbnail?.get(TAG.THUMBNAIL_OFFSET);
  const length = thumbnail?.get(TAG.THUMBNAIL_LENGTH);
  const ifds: Partial<Record<ReadIfd, ReadonlyMap<number, LooseValue>>> = {};
  const types: Partial<Record<ReadIfd, ReadonlyMap<number, number>>> = {};
  const tags: Partial<Record<ReadIfd, ReadonlySet<number>>> = {};
  for (const name of Object.keys(found) as ReadIfd[]) {
    const ifd = found[name]!;
    ifds[name] = ifd.values;
    types[name] = ifd.types;
    tags[name] = ifd.tags;
  }
  return {
    ifds,
    types,
    tags,
    hasThumbnail:
      typeof start === 'number' &&
      typeof length === 'number' &&
      length > 0 &&
      start >= 0 &&
      start < block.length,
    valid: true,
  };
}

/**
 * Read a TIFF-structured EXIF block (up to two leading `Exif\0\0` headers are removed). Never throws: a malformed or
 * refused block reads as empty (`valid` false).
 */
export function readExif(data: Uint8Array): ExifRead {
  try {
    return read(data);
  } catch {
    return EMPTY_EXIF;
  }
}
