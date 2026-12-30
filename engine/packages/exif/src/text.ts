// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The text rules of the stored shape: UTF-8 decoding with replacement, a printable-character test (from the frozen
// Unicode 15.1 table, so a newer Node does not change what is kept) and slicing by code points.
import { trimSpace } from '@imageprep/contract';
import { NOT_PRINTABLE } from './tables.js';

const decoder = new TextDecoder('utf-8', { fatal: false, ignoreBOM: true });

/** UTF-8 decoding with replacement: each maximal invalid subpart becomes one U+FFFD, a BOM is kept. */
export function decodeUtf8Replace(data: Uint8Array): string {
  return decoder.decode(data);
}

/** Whether a code point is printable, from the table in `tables.ts`. */
export function isPrintable(code: number): boolean {
  let low = 0;
  let high = NOT_PRINTABLE.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const [start, end] = NOT_PRINTABLE[mid]!;
    if (code < start) high = mid - 1;
    else if (code > end) low = mid + 1;
    else return false;
  }
  return true;
}

/** `"".join(c for c in text if c.isprintable())`. */
export function printableOnly(text: string): string {
  let out = '';
  for (const char of text) if (isPrintable(char.codePointAt(0)!)) out += char;
  return out;
}

/** The first `n` code points of `text`. */
export function codePointPrefix(text: string, n: number): string {
  let out = '';
  let count = 0;
  for (const char of text) {
    if (count++ === n) break;
    out += char;
  }
  return out;
}

/** The stored form of text: printable characters only, stripped, cut to `max` code points, stripped again. */
export function storedText(data: Uint8Array, max: number): string {
  return trimSpace(codePointPrefix(trimSpace(printableOnly(decodeUtf8Replace(data))), max));
}
