// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Zod schemas for lenient request fields, so a route takes what a form or a loose client sends: a character field strips
// whitespace and takes numbers, a boolean takes 'true' and 1, an integer takes '15' and '1.0'. Failures carry the field's
// own message through `message()` in `http`.
import { z } from 'zod';
import { UNICODE_DIGIT_RANGES } from './unicode-digits.js';

const TRUE_VALUES = new Set(['t', 'y', 'yes', 'true', 'on', '1']);
const FALSE_VALUES = new Set(['f', 'n', 'no', 'false', 'off', '0']);

/** A boolean field: true/false, 1/0 and the strings above, in any case. Anything else is left as it is (invalid). */
export function coerceBool() {
  return z.preprocess((value) => {
    if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : value;
    if (typeof value !== 'string') return value;
    const lower = value.toLowerCase();
    if (TRUE_VALUES.has(lower)) return true;
    if (FALSE_VALUES.has(lower)) return false;
    return value;
  }, z.boolean());
}

const DECIMAL_TAIL = /\.0*\s*$/;
const INT_TEXT = /^\s*[+-]?\d+(_\d+)*\s*$/;

/** An integer field: an int, a whole float, or a digit string (a sign, spaces around and `_` between digits are taken,
 *  a `.0` tail is dropped first). A bool, a fraction or text becomes NaN, which the schema refuses. */
export function coerceInt(range: { min?: number; max?: number } = {}) {
  let inner = z.number().int();
  if (range.min !== undefined) inner = inner.min(range.min);
  if (range.max !== undefined) inner = inner.max(range.max);
  return z.preprocess((value) => {
    if (value === null || value === undefined || typeof value === 'boolean') {
      return typeof value === 'boolean' ? Number.NaN : value;
    }
    if (typeof value !== 'string' && typeof value !== 'number') return Number.NaN;
    const text = String(value).replace(DECIMAL_TAIL, '');
    if (!INT_TEXT.test(text)) return Number.NaN;
    return Number(text.replaceAll('_', ''));
  }, inner);
}

/** The characters `trimSpace` removes (Unicode whitespace and the U+001C to U+001F separators), as character class source
 *  (for tests and the regex-based callers). JavaScript's `trim()` differs: it also strips U+FEFF and leaves U+001C to
 *  U+001F and U+0085. */
export const SPACE_CLASS =
  '\t\n\v\f\r\u001c-\u001f \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000';

/** Whether a UTF-16 unit is one of the `SPACE_CLASS` characters (all in the BMP, none a surrogate). */
export function isSpaceChar(code: number): boolean {
  return (
    (code >= 0x09 && code <= 0x0d) ||
    (code >= 0x1c && code <= 0x20) ||
    code === 0x85 ||
    code === 0xa0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000
  );
}

/**
 * Strips the `SPACE_CLASS` characters: an index walk from both ends, linear in the length. (A `[space]+$` regex with
 * `g` retries the anchor from every start position and is quadratic in a run of inner spaces: 40,000 took 1.2 s.)
 */
export function trimSpace(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && isSpaceChar(value.charCodeAt(start))) start++;
  while (end > start && isSpaceChar(value.charCodeAt(end - 1))) end--;
  return start === 0 && end === value.length ? value : value.slice(start, end);
}

/** Whether every character is a digit (decimal digits plus superscripts, circled digits and the other digit
 *  characters), from a fixed list of ranges: the answer must not move with the Unicode version of the Node that ships.
 *  False for an empty string. */
export function isUnicodeDigits(text: string): boolean {
  if (text === '') return false;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    let lo = 0;
    let hi = UNICODE_DIGIT_RANGES.length - 1;
    let found = false;
    while (lo <= hi && !found) {
      const mid = (lo + hi) >> 1;
      const [from, to] = UNICODE_DIGIT_RANGES[mid]!;
      if (code < from) hi = mid - 1;
      else if (code > to) lo = mid + 1;
      else found = true;
    }
    if (!found) return false;
  }
  return true;
}

/** A character field: numbers become strings, booleans and containers are refused, whitespace is stripped (unless the
 *  field keeps it, as the passwords do) before the length checks, `blank` says whether '' is allowed, and a NUL is
 *  refused. */
export function coerceChar(
  options: { max?: number; blank?: boolean; trim?: boolean } = {},
): z.ZodType<string, unknown> {
  const { max, blank = false, trim = true } = options;
  let inner = z.string();
  if (!blank) inner = inner.min(1);
  // Count code points: `.max()` counts UTF-16 units, so an emoji would count twice.
  const sized =
    max === undefined
      ? inner
      : inner.refine((v) => [...v].length <= max, {
          error: `Ensure this field has no more than ${max} characters.`,
        });
  const checked = sized.refine((v) => !v.includes('\0'), {
    error: 'Null characters are not allowed.',
  });
  return z.preprocess((value) => {
    if (typeof value === 'number') return trim ? trimSpace(String(value)) : String(value);
    if (typeof value === 'string') return trim ? trimSpace(value) : value;
    return value;
  }, checked) as unknown as z.ZodType<string, unknown>;
}
