// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Small numeric and text helpers with the rules the contract needs where JavaScript's differ: rounding half to even,
// integer parsing, exact integer division and quoting.
import { isUnicodeDigits, trimSpace } from '@imageprep/contract';
import { StepError } from './types.js';

/** Round to an integer, halves to the even neighbour (JavaScript's `Math.round` goes up). */
export function roundHalfEven(x: number): number {
  const f = Math.floor(x);
  const diff = x - f;
  if (diff < 0.5) return f;
  if (diff > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
}

/**
 * Round a double to `digits` places (0 to 22): the decimal nearest the double's exact value, read back
 * as a double. `toFixed` does the same but sends an exact tie up; here it goes to the even last digit. An exact
 * tie needs `x = m / 2^(digits + 1)` with `m` odd, so it is found without decimal arithmetic. NaN and the infinities
 * come back as they are.
 */
export function roundToDigits(x: number, digits: number): number {
  if (!Number.isFinite(x)) return x;
  if (!Number.isInteger(digits) || digits < 0 || digits > 22)
    throw new RangeError('0 to 22 digits');
  const t = x * 2 ** (digits + 1); // exact: a power of two
  if (Number.isSafeInteger(t) && t % 2 !== 0) {
    // x * 10^digits = t * 5^digits / 2, an odd number over 2: halfway between two integers
    const n = BigInt(t) * 5n ** BigInt(digits);
    const lower = (n - 1n) / 2n; // n is odd, so n - 1 is even and this is floor(n / 2) in either sign
    const even = lower % 2n === 0n ? lower : lower + 1n;
    // one rounding: the decimal string is read straight to the nearest double (Number(even) / 10^digits rounds
    // twice once `even` is past 2^53)
    const out = Number(`${even}e-${digits}`);
    return out === 0 && x < 0 ? -0 : out;
  }
  return Number(x.toFixed(digits));
}

/** `#rrggbb` to `[r, g, b]`; anything else is black (`_hex_to_rgb`). */
export function hexToRgb(hex: unknown): [number, number, number] {
  if (typeof hex !== 'string' || !hex.startsWith('#')) return [0, 0, 0];
  const h = hex.replace(/^#+/, '');
  if (h.length !== 6 || !/^[0-9a-fA-F]{6}$/.test(h)) return [0, 0, 0];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** Text with the control characters (DEL) and the line and paragraph separators taken out. */
export const stripControls = (text: string): string => text.replace(/[\p{Cc}\u2028\u2029]/gu, '');

// The whitespace the integer parse strips (not JavaScript's `\s`: U+0085 is in it and U+FEFF is not; and U+001C to
// U+001F are refused)
const SPACE_CHARS =
  '\\t\\n\\v\\f\\r\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const INT_TEXT = new RegExp(
  `^[${SPACE_CHARS}]*([+-]?)(\\p{Nd}+(?:_\\p{Nd}+)*)[${SPACE_CHARS}]*$`,
  'u',
);
const ND = /^\p{Nd}$/u;
/** The most digits an integer may have: a longer string is refused (it bounds the cost of the conversion). */
const INT_MAX_DIGITS = 4300;

/** A decimal digit's value: Unicode puts every `Nd` digit in a contiguous run of whole 0-to-9 sets. */
function digitValue(ch: string): number {
  const cp = ch.codePointAt(0)!;
  if (cp >= 0x30 && cp <= 0x39) return cp - 0x30;
  let start = cp;
  while (ND.test(String.fromCodePoint(start - 1))) start--;
  return (cp - start) % 10;
}

/**
 * `text` in base 10 as an exact integer, or null where it is not one. Accepted: surrounding whitespace, a
 * sign, any Unicode decimal digits, single underscores between digits, at most 4300 digits. "Decimal digit" is
 * `\p{Nd}` of the Node that runs (the pinned Node 24.24.0 reports Unicode 17.0 in `process.versions.unicode`), newer
 * than the Unicode 15.1 of the contract's digit list: a digit of a script added since is taken here. A caller that must
 * hold to that list on every code point checks `isUnicodeDigits` first, as `parseAspectRatio` does.
 */
export function parseBigInt(text: string): bigint | null {
  const m = INT_TEXT.exec(text);
  if (!m) return null;
  const body = m[2]!;
  // count before anything is allocated per character: a long string stops at the first digit past the cap
  let count = 0;
  for (let i = 0; i < body.length && count <= INT_MAX_DIGITS; i++) {
    const code = body.charCodeAt(i);
    if (code === 0x5f) continue; // '_'
    if (code >= 0xdc00 && code <= 0xdfff) continue; // the low half of a pair counted at its high half
    count++;
  }
  if (count > INT_MAX_DIGITS) return null;
  let digits = '';
  for (const ch of body) if (ch !== '_') digits += String(digitValue(ch));
  const value = BigInt(digits);
  return m[1] === '-' ? -value : value;
}

/** `parseBigInt` rounded to the nearest double; null where it is null. */
export function parseWholeNumber(text: string): number | null {
  const value = parseBigInt(text);
  return value === null ? null : Number(value);
}

/** An integer quotient past the largest double ("integer division result too large for a float"). */
export class NumberOverflowError extends StepError {
  constructor() {
    super('integer division result too large for a float');
  }
}

const bitLength = (n: bigint): number => n.toString(2).length;

/**
 * `a / b` for two positive integers: the exact quotient rounded once to the nearest double (ties to even),
 * 0.0 when it underflows, `NumberOverflowError` past the largest double. Plain division where both are exact doubles.
 */
export function trueDivide(a: bigint, b: bigint): number {
  if (a <= 0n || b <= 0n) throw new RangeError('trueDivide takes two positive integers');
  const safe = BigInt(Number.MAX_SAFE_INTEGER);
  if (a <= safe && b <= safe) return Number(a) / Number(b);
  // q = floor(a * 2^s / b) with at least 55 bits, the rest of the quotient kept as a sticky bit
  const s = 56 - (bitLength(a) - bitLength(b));
  const num = s >= 0 ? a << BigInt(s) : a;
  const den = s >= 0 ? b : b << BigInt(-s);
  const q = num / den;
  const sticky = num % den !== 0n;
  const exponent = bitLength(q) - 1 - s; // the value is in [2^exponent, 2^(exponent + 1))
  if (exponent > 1023) throw new NumberOverflowError();
  const ulp = Math.max(exponent - 52, -1074); // subnormals keep fewer bits
  const drop = ulp + s; // at least 3: q has 55 bits or more
  if (drop > bitLength(q)) return 0; // under half the smallest subnormal
  let kept = q >> BigInt(drop);
  const rest = q & ((1n << BigInt(drop)) - 1n);
  const half = 1n << BigInt(drop - 1);
  if (rest > half || (rest === half && (sticky || (kept & 1n) === 1n))) kept += 1n;
  const value = Number(kept) * 2 ** ulp;
  if (!Number.isFinite(value)) throw new NumberOverflowError();
  return value;
}

/**
 * `aspect_ratio_pad`'s parse of "W:H" (an integer on each side of the one colon, then `W / H` divided exactly, as
 * `trueDivide` does), shared by the step and the size plan so the memory estimate pads exactly when the step does.
 * The target ratio, or null where the step leaves the image as it is; `NumberOverflowError` where the quotient is past the
 * largest double.
 */
export function parsePadRatio(value: unknown): number | null {
  const parts = String(value ?? '').split(':');
  if (parts.length !== 2) return null;
  const w = parseBigInt(parts[0]!);
  const h = parseBigInt(parts[1]!);
  return w !== null && h !== null && w > 0n && h > 0n ? trueDivide(w, h) : null;
}

/** A string of digits in quotes: nothing to escape (every digit character is printable). */
const reprDigits = (text: string): string => `'${text}'`;

// What the quoting escapes: the non-printable characters (categories C and Z but the space; the unassigned ones as
// this Node's Unicode knows them)
const NOT_PRINTABLE = /(?! )[\p{C}\p{Z}]/u;

/**
 * An option value as the error messages quote it: a string in single quotes (double
 * when it holds a single quote and no double), backslash escapes for the quote, `\\`, `\t`, `\n`, `\r` and the
 * non-printable characters; `None` for a missing value.
 */
export function quotedRepr(value: unknown): string {
  if (value === null || value === undefined) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (typeof value !== 'string') return String(value);
  const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
  let out = quote;
  for (const ch of value) {
    if (ch === quote || ch === '\\') out += `\\${ch}`;
    else if (ch === '\t') out += '\\t';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (NOT_PRINTABLE.test(ch)) {
      const cp = ch.codePointAt(0)!;
      const hex = cp.toString(16);
      out +=
        cp < 0x100
          ? `\\x${hex.padStart(2, '0')}`
          : cp < 0x10000
            ? `\\u${hex.padStart(4, '0')}`
            : `\\U${hex.padStart(8, '0')}`;
    } else out += ch;
  }
  return out + quote;
}

/** At most `limit + 1` code points of `text` are counted. */
function codePointsUpTo(text: string, limit: number): number {
  let count = 0;
  for (let i = 0; i < text.length && count <= limit; i++) {
    const code = text.charCodeAt(i);
    if (code < 0xdc00 || code > 0xdfff) count++;
  }
  return count;
}

/**
 * `parse_aspect_ratio`: the value as text (empty for a falsy one), stripped and split at ":", two parts of one to four
 * code points that are digits by the contract's list (superscripts and circled digits pass it), each then parsed as an
 * integer; a digit that is not a decimal one (a superscript) fails there with the parse's own message.
 */
export function parseAspectRatio(value: unknown): [number, number] {
  const parts = trimSpace(value ? String(value) : '').split(':');
  const shaped = (p: string): boolean => {
    const n = codePointsUpTo(p, 4);
    return n > 0 && n <= 4 && isUnicodeDigits(p);
  };
  if (parts.length !== 2 || !parts.every(shaped)) {
    throw new StepError(`Aspect ratio must look like '16:9', got ${quotedRepr(value)}.`);
  }
  const side = (p: string): number => {
    const n = parseWholeNumber(p);
    if (n === null) throw new StepError(`invalid literal for int() with base 10: ${reprDigits(p)}`);
    return n;
  };
  const w = side(parts[0]!);
  const h = side(parts[1]!);
  if (w === 0 || h === 0) {
    throw new StepError(`Aspect ratio parts must be positive, got ${quotedRepr(value)}.`);
  }
  return [w, h];
}
