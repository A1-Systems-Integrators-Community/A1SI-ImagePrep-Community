// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// AVIF (HEIF): the Exif item of the primary picture, as libavif picks it. The boxes are walked with bounds: at
// most `MAX_BOXES` boxes in all, at most `MAX_ITEMS` items, `MAX_EXTENTS` extents an item, and an Exif payload past
// `MAX_PAYLOAD` is not read (the upload's own cap is 256 KiB).

export const MAX_BOXES = 1024;
export const MAX_ITEMS = 1024;
export const MAX_EXTENTS = 64;
export const MAX_PAYLOAD = 16 * 1024 * 1024;

class Malformed extends Error {}

interface Box {
  type: string;
  start: number;
  /** Where the body starts (after the size, type and any 64-bit size). */
  body: number;
  end: number;
}

interface Extent {
  offset: number;
  length: number;
}

export interface Item {
  id: number;
  method: number;
  base: number;
  extents: Extent[];
}

export interface Iloc {
  box: Box;
  version: number;
  offsetSize: number;
  lengthSize: number;
  baseSize: number;
  indexSize: number;
  items: Item[];
}

interface Meta {
  meta: Box;
  primary: number | null;
  infe: Map<number, string>;
  iinf: Box | null;
  iinfVersion: number;
  /** How many entries `iinf` holds. */
  iinfCount: number;
  iref: Box | null;
  irefVersion: number;
  /** cdsc references: from item -> the items it describes. */
  describes: Map<number, number[]>;
  iloc: Iloc | null;
  idat: Box | null;
}

export class Cursor {
  boxes = 0;
  constructor(readonly data: Uint8Array) {}

  uint(at: number, size: number): number {
    if (size === 0) return 0;
    if (at + size > this.data.length) throw new Malformed();
    let v = 0;
    for (let i = 0; i < size; i++) v = v * 256 + this.data[at + i]!;
    if (!Number.isSafeInteger(v)) throw new Malformed();
    return v;
  }

  type(at: number): string {
    if (at + 4 > this.data.length) throw new Malformed();
    return String.fromCharCode(...this.data.subarray(at, at + 4));
  }

  /** The boxes in [start, end). */
  boxesIn(start: number, end: number): Box[] {
    const out: Box[] = [];
    let at = start;
    while (at + 8 <= end) {
      if (++this.boxes > MAX_BOXES) throw new Malformed();
      let size = this.uint(at, 4);
      let body = at + 8;
      if (size === 1) {
        size = this.uint(at + 8, 8);
        body = at + 16;
      } else if (size === 0) size = end - at;
      if (size < body - at || at + size > end) throw new Malformed();
      out.push({ type: this.type(at + 4), start: at, body, end: at + size });
      at += size;
    }
    return out;
  }
}

function parseIloc(c: Cursor, box: Box): Iloc {
  let at = box.body;
  const version = c.uint(at, 1);
  if (version > 2) throw new Malformed();
  at += 4;
  const sizes = c.uint(at, 2);
  at += 2;
  const offsetSize = sizes >> 12;
  const lengthSize = (sizes >> 8) & 15;
  const baseSize = (sizes >> 4) & 15;
  const indexSize = version > 0 ? sizes & 15 : 0;
  for (const s of [offsetSize, lengthSize, baseSize, indexSize])
    if (![0, 4, 8].includes(s)) throw new Malformed();
  const idSize = version < 2 ? 2 : 4;
  const count = c.uint(at, idSize);
  at += idSize;
  if (count > MAX_ITEMS) throw new Malformed();
  const items: Item[] = [];
  for (let n = 0; n < count; n++) {
    const id = c.uint(at, idSize);
    at += idSize;
    let method = 0;
    if (version > 0) {
      method = c.uint(at, 2) & 15;
      at += 2;
    }
    at += 2; // data_reference_index
    const base = c.uint(at, baseSize);
    at += baseSize;
    const extentCount = c.uint(at, 2);
    at += 2;
    if (extentCount > MAX_EXTENTS) throw new Malformed();
    const extents: Extent[] = [];
    for (let e = 0; e < extentCount; e++) {
      at += indexSize;
      const offset = c.uint(at, offsetSize);
      at += offsetSize;
      const length = c.uint(at, lengthSize);
      at += lengthSize;
      extents.push({ offset, length });
    }
    items.push({ id, method, base, extents });
  }
  if (at > box.end) throw new Malformed();
  return { box, version, offsetSize, lengthSize, baseSize, indexSize, items };
}

export function parseMeta(c: Cursor): Meta | null {
  const top = c.boxesIn(0, c.data.length);
  if (top[0]?.type !== 'ftyp') return null;
  const meta = top.find((b) => b.type === 'meta');
  if (!meta) return null;
  const found: Meta = {
    meta,
    primary: null,
    infe: new Map(),
    iinf: null,
    iinfVersion: 0,
    iinfCount: 0,
    iref: null,
    irefVersion: 0,
    describes: new Map(),
    iloc: null,
    idat: null,
  };
  for (const box of c.boxesIn(meta.body + 4, meta.end)) {
    const version = c.uint(box.body, 1);
    if (box.type === 'pitm') found.primary = c.uint(box.body + 4, version === 0 ? 2 : 4);
    else if (box.type === 'iloc') found.iloc = parseIloc(c, box);
    else if (box.type === 'idat') found.idat = box;
    else if (box.type === 'iinf') {
      found.iinf = box;
      found.iinfVersion = version;
      const countSize = version === 0 ? 2 : 4;
      for (const infe of c.boxesIn(box.body + 4 + countSize, box.end)) {
        if (infe.type !== 'infe') continue;
        found.iinfCount += 1;
        const v = c.uint(infe.body, 1);
        if (v < 2) continue;
        const idSize = v === 2 ? 2 : 4;
        const id = c.uint(infe.body + 4, idSize);
        found.infe.set(id, c.type(infe.body + 4 + idSize + 2));
        if (found.infe.size > MAX_ITEMS) throw new Malformed();
      }
    } else if (box.type === 'iref') {
      found.iref = box;
      found.irefVersion = version;
      const idSize = version === 0 ? 2 : 4;
      for (const ref of c.boxesIn(box.body + 4, box.end)) {
        if (ref.type !== 'cdsc') continue;
        const from = c.uint(ref.body, idSize);
        const count = c.uint(ref.body + idSize, 2);
        if (count > MAX_ITEMS) throw new Malformed();
        const to: number[] = found.describes.get(from) ?? [];
        for (let i = 0; i < count; i++) to.push(c.uint(ref.body + idSize + 2 + i * idSize, idSize));
        found.describes.set(from, to);
      }
    }
  }
  return found;
}

/** Whether `data` starts with an `ftyp` box. */
export function isIsobmff(data: Uint8Array): boolean {
  return data.length >= 12 && String.fromCharCode(...data.subarray(4, 8)) === 'ftyp';
}

/**
 * libavif's Exif payload: the first Exif item that describes (`cdsc`) the
 * primary item, without its 4-byte TIFF-header offset field; null when there is none or the boxes are malformed.
 */
export function avifExif(data: Uint8Array): Uint8Array | null {
  try {
    const c = new Cursor(data);
    const m = parseMeta(c);
    if (!m?.iloc || m.primary === null) return null;
    for (const [id, type] of m.infe) {
      if (type !== 'Exif' || !(m.describes.get(id) ?? []).includes(m.primary)) continue;
      const item = m.iloc.items.find((i) => i.id === id);
      if (!item || item.method > 1) return null;
      const origin = item.method === 1 ? (m.idat ? m.idat.body : -1) : 0;
      const limit = item.method === 1 && m.idat ? m.idat.end : data.length;
      if (origin < 0) return null;
      const parts: Uint8Array[] = [];
      let total = 0;
      for (const e of item.extents) {
        const start = origin + item.base + e.offset;
        const end = e.length === 0 ? limit : start + e.length;
        if (end > limit || start > end) return null;
        total += end - start;
        if (total > MAX_PAYLOAD) return null;
        parts.push(data.subarray(start, end));
      }
      const payload = Buffer.concat(parts);
      if (payload.length < 4) return null;
      return payload.subarray(4);
    }
    return null;
  } catch (error) {
    if (error instanceof Malformed) return null;
    throw error;
  }
}
