// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The names downloaded files get, built in one place so each file is named
// the same way wherever it downloads: an original keeps its filename, an output is
// `<image>_<label>_<width>x<height>.<format>`, every ZIP entry is unique (`ArchiveNames`), and every
// `Content-Disposition` comes from `contentDisposition`.
//
// Names keep the user's spelling where that is safe. Only path separators, control characters, invisible format and
// bidi characters, and the characters Windows refuses are replaced. Every name stays within MAX_NAME_BYTES.
//
// This file stays ASCII on purpose: the invisible characters are built with String.fromCodePoint (raw bidi controls
// in source reorder the line in editors: Trojan Source), and a test fails on any format character here.
import { extensionOf } from './kinds.js';
import { COMBINING_RANGES, CASEFOLD_EXTRA } from './unicode-tables.js';

const enc = new TextEncoder();
const byteLength = (text: string): number => enc.encode(text).length;

const range = (first: number, last: number): string =>
  `${String.fromCodePoint(first)}-${String.fromCodePoint(last)}`;

// U+061C, U+200B-200F, U+2028-202E, U+2066-2069 and U+FEFF.
const INVISIBLE = [
  range(0x061c, 0x061c),
  range(0x200b, 0x200f),
  range(0x2028, 0x202e),
  range(0x2066, 0x2069),
  range(0xfeff, 0xfeff),
].join('');
const UNSAFE = new RegExp(`[\\x00-\\x1f\\x7f-\\x9f/\\\\:*?"<>|${INVISIBLE}]+`, 'gu');

const RESERVED = new Set<string>([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'CONIN$',
  'CONOUT$',
  ...['COM', 'LPT'].flatMap((dev) =>
    [
      ...'123456789',
      String.fromCharCode(0xb9),
      String.fromCharCode(0xb2),
      String.fromCharCode(0xb3),
    ].map((n) => `${dev}${n}`),
  ),
]);

export const MAX_NAME_BYTES = 200;
const SUFFIX_BYTES = 8;
const MAX_BASE_BYTES = MAX_NAME_BYTES - SUFFIX_BYTES;
const MAX_EXT_BYTES = 16;
const MAX_STEM_BYTES = 100;
const MAX_LABEL_BYTES = 60;

export const OUTPUT_FORMAT_FALLBACK = 'jpeg';
export const ASCII_FALLBACK = 'download';

/** Trims any of `chars` from the right end, or from both ends. */
function stripChars(text: string, chars: string, sides: 'both' | 'right'): string {
  let start = 0;
  let end = text.length;
  while (end > start && chars.includes(text[end - 1]!)) end--;
  if (sides === 'both') while (start < end && chars.includes(text[start]!)) start++;
  return text.slice(start, end);
}

/** `text` cut to at most `maxBytes` bytes of UTF-8 (none for a negative budget), never inside a character. */
export function fit(text: string, maxBytes: number): string {
  const budget = Math.max(0, maxBytes);
  let used = 0;
  let out = '';
  for (const ch of text) {
    const n = byteLength(ch);
    if (used + n > budget) break;
    used += n;
    out += ch;
  }
  return out;
}

/** `["photo", ".jpg"]` for `photo.jpg`. No dot, only a leading one, or more than 16 bytes after the last: none. */
export function splitExtension(name: string): [string, string] {
  const dot = name.lastIndexOf('.');
  if (dot < 0) return [name, ''];
  const stem = name.slice(0, dot);
  const ext = name.slice(dot + 1);
  if (!stem || byteLength(ext) > MAX_EXT_BYTES) return [name, ''];
  return [stem, `.${ext}`];
}

function fitName(stem: string, tail: string, maxBytes: number): string {
  return stripChars(fit(stem, maxBytes - byteLength(tail)), ' .', 'right') + tail;
}

/** `text` as a single file name every common filesystem accepts, or `fallback` when nothing usable is left. */
export function safeName(text: string | null | undefined, fallback = ''): string {
  let cleaned = (text ?? '').normalize('NFC').replace(UNSAFE, '-');
  cleaned = stripChars(cleaned, ' .', 'both');
  if (!cleaned) return fallback;
  const first = stripChars(cleaned.split('.', 1)[0]!, ' .', 'right').toUpperCase();
  if (RESERVED.has(first)) cleaned = `_${cleaned}`;
  if (byteLength(cleaned) > MAX_BASE_BYTES) {
    cleaned = fitName(...splitExtension(cleaned), MAX_BASE_BYTES);
  }
  return cleaned || fallback;
}

/** What an output's name is made from. */
export interface StoredName {
  pk: string;
  filename: string;
  /** The stored key (`Image.file.name`). */
  file: string;
}

export interface NamedImage extends StoredName {
  /** The stored content type, from the file's first bytes. */
  content_type: string;
}

export interface NamedOutput {
  format: string;
  width: number | null;
  height: number | null;
  preset_label: string;
}

/** The extensions each stored type downloads under; the first is the one added. */
const TYPE_EXTENSIONS: ReadonlyMap<string, readonly string[]> = new Map([
  ['image/jpeg', ['.jpg', '.jpeg', '.jfif', '.jpe']],
  ['image/png', ['.png']],
  ['image/webp', ['.webp']],
  ['image/avif', ['.avif']],
  ['image/tiff', ['.tif', '.tiff']],
]);

/** The filename made safe, else `image-<id>` with the stored file's extension. */
function madeSafe(image: StoredName): string {
  const fallback = `image-${String(image.pk).slice(0, 8)}${splitExtension(image.file || '')[1]}`;
  return safeName(image.filename, fallback);
}

/** The stored type's extensions, or for any other type the stored file's own; null when neither is known. */
function fittingExtensions(image: NamedImage): readonly string[] | null {
  const known = TYPE_EXTENSIONS.get(image.content_type);
  if (known) return known;
  const stored = extensionOf(image.file || '');
  return stored ? [stored] : null;
}

/**
 * The original's download name: its filename made safe. **A name whose extension does not fit the content gets the right one appended** (`holiday.jpg.hta.jpg`): an import checks a
 * file's bytes, not its name, and the system opens a download by its name.
 */
export function imageName(image: NamedImage): string {
  const name = madeSafe(image);
  const fitting = fittingExtensions(image);
  if (fitting === null || fitting.includes(extensionOf(name))) return name;
  return fitName(name, fitting[0]!, MAX_BASE_BYTES);
}

/** The image's name without its extension: what an output is named after. */
export function imageStem(image: StoredName): string {
  return splitExtension(madeSafe(image))[0];
}

/** An output's file extension, from its format; `jpeg` when it has none. */
export function outputExtension(output: Pick<NamedOutput, 'format'>): string {
  const cleaned = (output.format || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 10);
  return cleaned || OUTPUT_FORMAT_FALLBACK;
}

/** `<image>_<label>_<width>x<height>.<format>`, the same in every ZIP and in the file proxy's header. */
export function outputName(image: StoredName, output: NamedOutput): string {
  const label = stripChars(fit(safeName(output.preset_label), MAX_LABEL_BYTES), ' .', 'right');
  const rest: string[] = label ? [label] : [];
  if (output.width && output.height) {
    const size = `${output.width}x${output.height}`;
    if (!new RegExp(`(?<!\\p{Nd})${size}(?!\\p{Nd})`, 'u').test(label)) rest.push(size);
  }
  const tail = rest.map((part) => `_${part}`).join('') + `.${outputExtension(output)}`;
  const stem = stripChars(
    fit(imageStem(image), Math.min(MAX_STEM_BYTES, MAX_BASE_BYTES - byteLength(tail))),
    ' .',
    'right',
  );
  return `${stem}${tail}`;
}

/** The platform bundle's `<image>_<platform>_<preset>.<format>`. */
export function platformOutputName(
  image: StoredName,
  output: Pick<NamedOutput, 'format'>,
  platform: string,
  preset: string,
): string {
  const tail = `_${platform}_${preset}.${outputExtension(output)}`;
  const stem = stripChars(
    fit(imageStem(image), Math.min(MAX_STEM_BYTES, MAX_BASE_BYTES - byteLength(tail))),
    ' .',
    'right',
  );
  return `${stem}${tail}`;
}

/** A batch, platform or job ZIP's own name. */
export function zipName(base: string, suffix = ''): string {
  const tail = `${suffix}.zip`;
  const word = Array.from(base.replace(/[^\p{L}\p{N}_\-.]/gu, '_'))
    .slice(0, 100)
    .join('');
  const stem = safeName(word, ASCII_FALLBACK);
  return `${stripChars(fit(stem, MAX_BASE_BYTES - byteLength(tail)), ' .', 'right')}${tail}`;
}

/** A nonzero canonical combining class: a binary search over the generated ranges. */
function isCombining(cp: number): boolean {
  let lo = 0;
  let hi = COMBINING_RANGES.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [a, b] = COMBINING_RANGES[mid]!;
    if (cp < a) hi = mid - 1;
    else if (cp > b) lo = mid + 1;
    else return true;
  }
  return false;
}

// What the plain filename= beside filename* can't hold, with the underscores around a run of it.
const NOT_PLAIN = /_*(?:[^\x20-\x7e]|["\\])+_*/g;

function plain(text: string): string {
  let out = '';
  for (const c of text) {
    const cp = c.codePointAt(0)!;
    if (cp >= 0x20 && cp <= 0x7e) {
      out += c;
    } else if (!isCombining(cp)) {
      let folded = '';
      for (const d of c.normalize('NFKD')) if (!isCombining(d.codePointAt(0)!)) folded += d;
      out += /^[A-Za-z0-9]+$/.test(folded) ? folded : '\x00';
    }
  }
  return out.replace(NOT_PLAIN, '_');
}

/** `name` in printable ASCII, for the `filename` a client reads when it reads no `filename*`. */
export function asciiName(name: string): string {
  const [rawStem, rawExt] = splitExtension(name);
  const stem = stripChars(plain(rawStem), ' ._-', 'both');
  const ext = stripChars(plain(rawExt), ' _', 'right');
  return safeName(`${stem || ASCII_FALLBACK}${ext}`, ASCII_FALLBACK);
}

/** Percent-encodes every UTF-8 byte but `A-Za-z0-9_.-~`. */
function quote(text: string): string {
  let out = '';
  for (const byte of enc.encode(text)) {
    const c = String.fromCharCode(byte);
    out += /[A-Za-z0-9_.\-~]/.test(c) ? c : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
  }
  return out;
}

/** The `Content-Disposition` value for a file downloaded as `name`: `attachment`, or `inline` for the file proxy.
 *  The name goes through `safeName` first; an ASCII `filename` comes before a `filename*`. */
export function contentDisposition(name: string, options: { asAttachment: boolean }): string {
  const safe = safeName(name, ASCII_FALLBACK);
  const disposition = options.asAttachment ? 'attachment' : 'inline';
  if (/^[\t \x21-\x7e]*$/.test(safe)) {
    return `${disposition}; filename="${safe.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  }
  return `${disposition}; filename="${asciiName(safe)}"; filename*=utf-8''${quote(safe)}`;
}

/**
 * Full case folding: `toLowerCase()` plus the generated list of characters whose folding differs from lower-casing
 * (the sharp s, the final sigma, ligatures). Exact for the Unicode version of that list.
 */
export function casefold(text: string): string {
  let out = '';
  for (const ch of text) out += CASEFOLD_EXTRA.get(ch.codePointAt(0)!) ?? ch.toLowerCase();
  return out;
}

const key = (path: string): string => casefold(path.normalize('NFC'));

/** Hands out a ZIP's entry names, each unique in that ZIP (compared NFC-normalised and case-folded). */
export class ArchiveNames {
  private readonly taken = new Set<string>();
  private readonly next = new Map<string, number>();

  /** `path` (`folder/name.ext`), or the first `folder/name (n).ext` no earlier entry has. */
  claim(path: string): string {
    const slash = path.lastIndexOf('/');
    const folder = slash < 0 ? '' : path.slice(0, slash);
    const sep = slash < 0 ? '' : '/';
    let name = slash < 0 ? path : path.slice(slash + 1);
    const [firstStem, ext] = splitExtension(name);
    let stem = firstStem;
    if (byteLength(name) > MAX_NAME_BYTES) {
      name = fitName(stem, ext, MAX_NAME_BYTES);
      stem = splitExtension(name)[0];
      path = `${folder}${sep}${name}`;
    }
    const base = key(path);
    if (!this.taken.has(base)) {
      this.taken.add(base);
      return path;
    }
    let n = this.next.get(base) ?? 2;
    let candidate: string;
    for (;;) {
      const suffix = ` (${n})`;
      candidate = `${folder}${sep}${fitName(stem, suffix + ext, MAX_NAME_BYTES)}`;
      n += 1;
      if (!this.taken.has(key(candidate))) break;
    }
    this.next.set(base, n);
    this.taken.add(key(candidate));
    return candidate;
  }
}
