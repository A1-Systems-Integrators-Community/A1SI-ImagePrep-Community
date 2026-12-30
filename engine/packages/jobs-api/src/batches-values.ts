// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The value rules the batch routes need: which strings and numbers read as a UUID id, and the text a JSON value is stored
// as when it lands in a text column unvalidated.

/** Base 16: whitespace around, a sign, an optional `0x`, underscores between digits. */
function parseHexInt(text: string): bigint | null {
  const m = /^\s*([+-]?)(0[xX])?(_?[0-9a-fA-F]+(?:_[0-9a-fA-F]+)*)\s*$/.exec(text);
  if (!m) return null;
  const digits = m[3]!;
  // `int('_1', 16)` is refused; `int('0x_1', 16)` is accepted.
  if (digits.startsWith('_') && !m[2]) return null;
  const value = BigInt(`0x${digits.replaceAll('_', '')}`);
  return m[1] === '-' ? -value : value;
}

const LIMIT = 1n << 128n;
const hex32 = (value: bigint): string => value.toString(16).padStart(32, '0');

/**
 * A UUID from a string in any of its spellings or from a JSON integer, as the database form (32 lower-case hex digits);
 * null when it is neither.
 */
export function parseUuid(value: unknown): string | null {
  if (typeof value === 'number' || typeof value === 'boolean') {
    if (typeof value === 'number' && !Number.isInteger(value)) return null;
    const n = BigInt(Number(value));
    return n >= 0n && n < LIMIT ? hex32(n) : null;
  }
  if (typeof value !== 'string') return null;
  let text = value.replaceAll('urn:', '').replaceAll('uuid:', '');
  text = text.replace(/^[{}]+/, '').replace(/[{}]+$/, '');
  text = text.replaceAll('-', '');
  if ([...text].length !== 32) return null;
  const n = parseHexInt(text);
  return n !== null && n >= 0n && n < LIMIT ? hex32(n) : null;
}

/** A quoted, escaped string: single quotes, or double quotes when only a single quote is in the text. */
function stringRepr(text: string): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  let out = quote;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (char === '\\') out += '\\\\';
    else if (char === quote) out += `\\${quote}`;
    else if (char === '\n') out += '\\n';
    else if (char === '\r') out += '\\r';
    else if (char === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f) out += `\\x${code.toString(16).padStart(2, '0')}`;
    else out += char;
  }
  return out + quote;
}

/** A parsed JSON value in the message form: `None`, `True`, `False`, quoted strings, lists and objects. */
function quotedRepr(value: unknown): string {
  if (value === null) return 'None';
  if (value === true) return 'True';
  if (value === false) return 'False';
  if (typeof value === 'string') return stringRepr(value);
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return `[${value.map(quotedRepr).join(', ')}]`;
  const entries = Object.entries(value as Record<string, unknown>);
  return `{${entries.map(([k, v]) => `${stringRepr(k)}: ${quotedRepr(v)}`).join(', ')}}`;
}

/** The text of a parsed JSON value; null for null, which the column refuses. */
export function jsonText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  return quotedRepr(value);
}
