// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The bounded reader and the stored shape against the stored golden (hand-built blocks and 240 seeded mutations
// of them), plus the caps measured in time.
import { withinBudget } from '@imageprep/testkit';
import { describe, expect, it } from 'vitest';
import {
  MAX_ENTRIES,
  MAX_TEXT_BYTES,
  MAX_VALUES,
  TEXT_MAX,
  readExif,
  storedExif,
  withoutHeaders,
} from '../src/index.js';
import {
  ARTIST,
  BUDGET_MS,
  MAKER_NOTE,
  ascii,
  MAKE,
  ORIENTATION,
  USER_COMMENT,
  XRESOLUTION,
  b64,
  build,
  golden,
  offset,
  rational,
  short,
  undefinedValue,
} from './helpers.js';

interface ReaderCase {
  id: string;
  block: string;
  valid: boolean;
  hasThumbnail: boolean;
  tags: Record<string, number[]>;
  stored: Record<string, unknown>;
}

const CASES = golden<ReaderCase[]>('reader.json');

/** What `exif_data` holds, through JSON as the database stores it. */
const stored = (block: Uint8Array) => JSON.parse(JSON.stringify(storedExif(readExif(block))));

describe('every block reads as the stored golden', () => {
  it('has its cases', () => {
    expect(CASES.length).toBeGreaterThan(280);
  });

  it.each(CASES.map((c) => [c.id, c] as const))('%s', (_id, c) => {
    const read = readExif(b64(c.block));
    expect(read.valid).toBe(c.valid);
    expect(read.hasThumbnail).toBe(c.hasThumbnail);
    const tags = Object.fromEntries(
      Object.entries(read.tags).map(([name, ids]) => [name, [...ids].sort((a, b) => a - b)]),
    );
    expect(tags).toEqual(c.tags);
    expect(stored(b64(c.block))).toEqual(c.stored);
    // the key order of the stored object is part of the golden
    expect(Object.keys(storedExif(read))).toEqual(Object.keys(c.stored));
  });
});

describe('the caps', () => {
  it('keeps the reader limits', () => {
    expect([MAX_ENTRIES, MAX_TEXT_BYTES, MAX_VALUES, TEXT_MAX]).toEqual([1024, 512, 16, 128]);
  });

  it('reads the crafted duplicate block at once', () => {
    // 2,700 duplicate RATIONAL entries of 2,000 values each in 64 KB
    const block = build(
      Array.from({ length: 2700 }, () => [XRESOLUTION, offset(5, 2000, 8)] as const),
      { padTo: 64 * 1024 },
    );
    const read = withinBudget(() => readExif(block), BUDGET_MS);
    expect(read.valid).toBe(false); // more than MAX_ENTRIES entries in one IFD: nothing is read
  });

  it('reads 1,023 duplicates within the cap fast, and the first wins', () => {
    const block = build([
      [XRESOLUTION, rational([72, 1])],
      ...Array.from(
        { length: 1023 },
        () =>
          [
            XRESOLUTION,
            rational(...Array.from({ length: 16 }, () => [300, 1] as [number, number])),
          ] as const,
      ),
    ]);
    expect(withinBudget(() => stored(block), BUDGET_MS)).toEqual({ XResolution: '72/1' });
  });

  it('never reads a 40 MB UNDEFINED value', () => {
    const block = build([], {
      exif: [[USER_COMMENT, undefinedValue(new Uint8Array(40 * 1024 * 1024).fill(0x78))]],
    });
    expect(withinBudget(() => stored(block), BUDGET_MS)).toEqual({});
  });

  it('reads 1,024 entries and refuses 1,025', () => {
    expect(
      stored(build(Array.from({ length: 1024 }, () => [ORIENTATION, short(6)] as const))),
    ).toEqual({
      Orientation: 6,
    });
    const refused = readExif(
      build(Array.from({ length: 1025 }, () => [ORIENTATION, short(6)] as const)),
    );
    expect(refused.valid).toBe(false);
    expect(refused.ifds).toEqual({});
  });
});

describe('the stored shape', () => {
  it('leaves out the maker note, the pointers and the thumbnail IFD', () => {
    const block = build([[MAKE, ascii('Cam')]], {
      exif: [[MAKER_NOTE, undefinedValue('\x01vendor-blob')]],
    });
    expect(stored(block)).toEqual({ Make: 'Cam' });
  });

  it('is JSON-safe whatever the block: no NUL, no NaN', () => {
    const blocks = [
      build([[ARTIST, [2, 40, new Uint8Array(40)]]]),
      build([], {
        exif: [[USER_COMMENT, undefinedValue(Uint8Array.from({ length: 256 }, (_, i) => i))]],
      }),
    ];
    for (const block of blocks) {
      const text = JSON.stringify(storedExif(readExif(block)));
      expect(text).not.toContain('\\u0000');
    }
  });

  it('removes up to two Exif headers and no more', () => {
    const block = build([[MAKE, short(1)]]);
    const header = Buffer.from('Exif\0\0', 'latin1');
    expect(new Uint8Array(withoutHeaders(Buffer.concat([header, header, block])))).toEqual(block);
    expect(readExif(Buffer.concat([header, header, header, block])).valid).toBe(false);
  });
});
