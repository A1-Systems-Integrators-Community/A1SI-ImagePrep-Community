// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Crafted JPEG headers for `mpf.ts`, each with its expected format (frozen data, taken from Pillow 13.0.0). A header
// is enough: the format is decided before any pixel is decoded.

interface Tag {
  tag: number;
  type: number;
  count: number;
  /** The value's bytes: inline when count x unit is at most 4, else placed after the IFD. */
  value: number[];
  /** An out-of-line offset to write instead of the real one. */
  offset?: number;
}

const UNIT: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 8: 2, 16: 8 };

function u16(v: number, le: boolean): number[] {
  return le ? [v & 255, v >> 8] : [v >> 8, v & 255];
}
function u32(v: number, le: boolean): number[] {
  const b = [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  return le ? b.reverse() : b;
}

/** An MP index: a TIFF header (`prefix`), one IFD at offset 8 and its out-of-line values after it. */
export function mpIndex(
  tags: Tag[],
  {
    prefix = 'II*\0',
    le = true,
    tagCount,
  }: { prefix?: string; le?: boolean; tagCount?: number } = {},
): number[] {
  const head = [...prefix].map((c) => c.charCodeAt(0));
  const out = [...head, ...u32(8, le), ...u16(tagCount ?? tags.length, le)];
  let dataAt = 8 + 2 + 12 * tags.length + 4;
  const data: number[] = [];
  for (const t of tags) {
    out.push(...u16(t.tag, le), ...u16(t.type, le), ...u32(t.count, le));
    if (t.count * (UNIT[t.type] ?? 1) <= 4) {
      out.push(...[...t.value, 0, 0, 0, 0].slice(0, 4));
    } else {
      out.push(...u32(t.offset ?? dataAt, le));
      data.push(...t.value);
      dataAt += t.value.length;
    }
  }
  return [...out, 0, 0, 0, 0, ...data];
}

/** `count` MP entries of 16 bytes with this attribute (bits 24-26 are the picture format: 0 is JPEG). */
export function mpEntries(count: number, le = true, attribute = 0x020002): number[] {
  const one = [...u32(attribute, le), ...u32(1000, le), ...u32(0, le), 0, 0, 0, 0];
  return Array.from({ length: count }, () => one).flat();
}

export const quantTag = (n: number, le = true): Tag => ({
  tag: 0xb001,
  type: 4,
  count: 1,
  value: u32(n, le),
});
export const entriesTag = (value: number[], type = 7): Tag => ({
  tag: 0xb002,
  type,
  count: value.length,
  value,
});
const twoPictures = (le = true) =>
  mpIndex([quantTag(2, le), entriesTag(mpEntries(2, le))], le ? {} : { prefix: 'MM\0*', le });

function segment(marker: number, body: number[]): number[] {
  return [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
}
const app2Mpf = (index: number[]) => segment(0xe2, [0x4d, 0x50, 0x46, 0, ...index]);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
// SOF0 8 x 8, one component; SOS for it
const SOF = segment(0xc0, [8, 0, 8, 0, 8, 1, 1, 0x11, 0]);
const SOS = segment(0xda, [1, 1, 0, 0, 63, 0]);

/** SOI, the given segments, SOF, SOS, a scan byte and EOI. */
export function jpeg(...segments: number[][]): Uint8Array {
  return new Uint8Array([0xff, 0xd8, ...segments.flat(), ...SOF, ...SOS, 0, 0xff, 0xd9]);
}

export const MPF_CASES: { name: string; bytes: Uint8Array; format: 'MPO' | 'JPEG' }[] = [
  { name: 'two pictures, little-endian', bytes: jpeg(app2Mpf(twoPictures())), format: 'MPO' },
  { name: 'two pictures, big-endian', bytes: jpeg(app2Mpf(twoPictures(false))), format: 'MPO' },
  { name: 'no MPF segment', bytes: jpeg(), format: 'JPEG' },
  {
    name: 'one picture',
    bytes: jpeg(app2Mpf(mpIndex([quantTag(1), entriesTag(mpEntries(1))]))),
    format: 'JPEG',
  },
  {
    name: 'zero pictures',
    bytes: jpeg(app2Mpf(mpIndex([quantTag(0), entriesTag(mpEntries(1))]))),
    format: 'JPEG',
  },
  {
    name: 'Ultra HDR (an APP1 with hdrgm:Version)',
    bytes: jpeg(segment(0xe1, ascii('<x:xmpmeta hdrgm:Version="1.0"/>')), app2Mpf(twoPictures())),
    format: 'JPEG',
  },
  {
    name: 'fewer entries than pictures',
    bytes: jpeg(app2Mpf(mpIndex([quantTag(3), entriesTag(mpEntries(2))]))),
    format: 'JPEG',
  },
  {
    name: 'an entry whose picture is not JPEG',
    bytes: jpeg(app2Mpf(mpIndex([quantTag(2), entriesTag(mpEntries(2, true, 0x01020002))]))),
    format: 'JPEG',
  },
  {
    name: 'NumberOfImages as a rational',
    bytes: jpeg(
      app2Mpf(
        mpIndex([
          { tag: 0xb001, type: 5, count: 1, value: [2, 0, 0, 0, 1, 0, 0, 0] },
          entriesTag(mpEntries(2)),
        ]),
      ),
    ),
    format: 'JPEG',
  },
  {
    name: 'NumberOfImages as an inline SHORT',
    bytes: jpeg(
      app2Mpf(
        mpIndex([{ tag: 0xb001, type: 3, count: 1, value: [2, 0] }, entriesTag(mpEntries(2))]),
      ),
    ),
    format: 'MPO',
  },
  {
    name: 'NumberOfImages as a negative SSHORT',
    bytes: jpeg(
      app2Mpf(
        mpIndex([
          { tag: 0xb001, type: 8, count: 1, value: [0xfe, 0xff] },
          entriesTag(mpEntries(2)),
        ]),
      ),
    ),
    format: 'JPEG',
  },
  {
    name: 'NumberOfImages with two values: the first counts',
    bytes: jpeg(
      app2Mpf(
        mpIndex([
          { tag: 0xb001, type: 4, count: 2, value: [2, 0, 0, 0, 1, 0, 0, 0] },
          entriesTag(mpEntries(2)),
        ]),
      ),
    ),
    format: 'MPO',
  },
  {
    name: 'NumberOfImages as a LONG8',
    bytes: jpeg(
      app2Mpf(
        mpIndex([
          { tag: 0xb001, type: 16, count: 1, value: [2, 0, 0, 0, 0, 0, 0, 0] },
          entriesTag(mpEntries(2)),
        ]),
      ),
    ),
    format: 'MPO',
  },
  {
    name: 'entries as BYTE',
    bytes: jpeg(app2Mpf(mpIndex([quantTag(2), entriesTag(mpEntries(2), 1)]))),
    format: 'MPO',
  },
  {
    name: 'entries as ASCII',
    bytes: jpeg(app2Mpf(mpIndex([quantTag(2), entriesTag(mpEntries(2), 2)]))),
    format: 'JPEG',
  },
  {
    name: 'entries as SHORT',
    bytes: jpeg(app2Mpf(mpIndex([quantTag(2), entriesTag(mpEntries(2), 3)]))),
    format: 'JPEG',
  },
  {
    name: 'no MPEntry',
    bytes: jpeg(app2Mpf(mpIndex([quantTag(2)]))),
    format: 'JPEG',
  },
  {
    name: 'no NumberOfImages',
    bytes: jpeg(app2Mpf(mpIndex([entriesTag(mpEntries(2))]))),
    format: 'JPEG',
  },
  {
    name: 'a BigTIFF header',
    bytes: jpeg(app2Mpf(mpIndex([quantTag(2), entriesTag(mpEntries(2))], { prefix: 'II+\0' }))),
    format: 'JPEG',
  },
  {
    name: 'not a TIFF header',
    bytes: jpeg(app2Mpf(mpIndex([quantTag(2), entriesTag(mpEntries(2))], { prefix: 'XX*\0' }))),
    format: 'JPEG',
  },
  {
    name: 'an index shorter than its header',
    bytes: jpeg(app2Mpf([0x49, 0x49, 0x2a, 0, 8])),
    format: 'JPEG',
  },
  {
    name: 'an IFD offset past the index',
    bytes: jpeg(app2Mpf([0x49, 0x49, 0x2a, 0, 200, 0, 0, 0])),
    format: 'JPEG',
  },
  {
    // entry bytes 01 00 00 00: a JPEG picture read little-endian, not one read big-endian
    name: 'MM\\0+ is a big-endian IFD whose entries are read little-endian',
    bytes: jpeg(
      app2Mpf(
        mpIndex([quantTag(2, false), entriesTag(mpEntries(2, false, 0x01000000))], {
          prefix: 'MM\0+',
          le: false,
        }),
      ),
    ),
    format: 'MPO',
  },
  {
    name: 'MM*\\0 with big-endian entries that read as non-JPEG little-endian',
    bytes: jpeg(
      app2Mpf(
        mpIndex([quantTag(2, false), entriesTag(mpEntries(2, false, 0x00000001))], {
          prefix: 'MM*\0',
          le: false,
        }),
      ),
    ),
    format: 'JPEG',
  },
  {
    name: 'the MPF segment after SOS is not read',
    bytes: new Uint8Array([...jpeg(), ...app2Mpf(twoPictures())]),
    format: 'JPEG',
  },
  {
    name: 'two MPF segments: the last (one picture) wins',
    bytes: jpeg(app2Mpf(twoPictures()), app2Mpf(mpIndex([quantTag(1), entriesTag(mpEntries(1))]))),
    format: 'JPEG',
  },
  {
    name: 'two MPF segments: the last (two pictures) wins',
    bytes: jpeg(app2Mpf(mpIndex([quantTag(1), entriesTag(mpEntries(1))])), app2Mpf(twoPictures())),
    format: 'MPO',
  },
  {
    name: 'fill bytes and junk between markers',
    bytes: jpeg([0xff, 0xff, 0xff], app2Mpf(twoPictures()), [0x12, 0x34]),
    format: 'MPO',
  },
  {
    name: 'a duplicate NumberOfImages: the first counts',
    bytes: jpeg(app2Mpf(mpIndex([quantTag(1), quantTag(2), entriesTag(mpEntries(2))]))),
    format: 'JPEG',
  },
  {
    name: 'an IFD whose tag count runs past the index keeps the tags read',
    bytes: jpeg(app2Mpf(mpIndex([quantTag(2), entriesTag(mpEntries(2))], { tagCount: 40 }))),
    format: 'MPO',
  },
  {
    name: 'entries at an offset past the index',
    bytes: jpeg(app2Mpf(mpIndex([quantTag(2), { ...entriesTag(mpEntries(2)), offset: 4000 }]))),
    format: 'JPEG',
  },
  {
    name: 'an unsupported tag type is skipped',
    bytes: jpeg(
      app2Mpf(
        mpIndex([
          { tag: 0xb000, type: 99, count: 1, value: [1] },
          quantTag(2),
          entriesTag(mpEntries(2)),
        ]),
      ),
    ),
    format: 'MPO',
  },
  {
    name: 'an oversized tag uses up the data budget',
    bytes: jpeg(
      app2Mpf(
        mpIndex([
          { tag: 0xb000, type: 7, count: 70000, value: [], offset: 0 },
          quantTag(2),
          entriesTag(mpEntries(2)),
        ]),
      ),
    ),
    format: 'JPEG',
  },
];
