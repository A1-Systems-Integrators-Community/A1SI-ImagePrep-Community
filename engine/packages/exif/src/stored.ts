// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The one shape `exif_data` stores:
// the 0th, Exif and GPS IFDs keyed by the tag names of `tags.ts`; never the 1st IFD, the maker note, the IFD pointers
// or a value of TIFF's IFD type. The camera, lens, exposure and date fields (`CAMERA_FIELDS`) have a kind
// each; other text keeps its printable characters, stripped and cut to 128; other rationals are "n/d" text.
import { TAG, TAGS, TYPE } from './tags.js';
import type { ExifRead, LooseValue, ReadIfd } from './reader.js';
import { storedText } from './text.js';

/** Stored text is at most this many characters (code points). */
export const TEXT_MAX = 128;

/** A stored value: JSON. */
export type StoredValue = string | number | readonly number[];

const NOT_STORED: ReadonlySet<number> = new Set([
  TAG.EXIF_POINTER,
  TAG.GPS_POINTER,
  TAG.INTEROP_POINTER,
  TAG.MAKER_NOTE,
]);

type Kind = 'text' | 'number' | 'rational' | 'signed' | 'rationals';

/** The camera's fields and the kind each is stored as, by (IFD, tag). */
const CAMERA_FIELDS: ReadonlyArray<readonly [string, 'Exif' | '0th', number, Kind]> = [
  ['Make', '0th', 271, 'text'],
  ['Model', '0th', 272, 'text'],
  ['LensInfo', '0th', 50736, 'rationals'],
  ['ExposureTime', 'Exif', 33434, 'rational'],
  ['FNumber', 'Exif', 33437, 'rational'],
  ['ExposureProgram', 'Exif', 34850, 'number'],
  ['ISOSpeedRatings', 'Exif', 34855, 'number'],
  ['DateTimeOriginal', 'Exif', 36867, 'text'],
  ['OffsetTimeOriginal', 'Exif', 36881, 'text'],
  ['ExposureBiasValue', 'Exif', 37380, 'signed'],
  ['MeteringMode', 'Exif', 37383, 'number'],
  ['Flash', 'Exif', 37385, 'number'],
  ['FocalLength', 'Exif', 37386, 'rational'],
  ['FocalLengthIn35mmFilm', 'Exif', 41989, 'number'],
  ['LensSpecification', 'Exif', 42034, 'rationals'],
  ['LensMake', 'Exif', 42035, 'text'],
  ['LensModel', 'Exif', 42036, 'text'],
];

const FIELDS_BY_TAG = new Map(CAMERA_FIELDS.map(([, ifd, tag, kind]) => [`${ifd}/${tag}`, kind]));

const isInt = (v: LooseValue): v is number => typeof v === 'number';
const isTuple = (v: LooseValue): v is readonly LooseValue[] => Array.isArray(v);

function validPair(value: LooseValue, signed: boolean): value is readonly [number, number] {
  const [low, high] = signed ? [-(2 ** 31), 2 ** 31] : [0, 2 ** 32];
  return (
    isTuple(value) && value.length === 2 && value.every((v) => isInt(v) && low <= v && v < high)
  );
}

function rational(pair: readonly LooseValue[]): string {
  const [numerator, denominator] = pair as readonly [number, number];
  return denominator ? `${numerator}/${denominator}` : `${numerator}`;
}

/** One of those fields: the stored value, or null when it is not of its kind. */
function fieldValue(kind: Kind, value: LooseValue): StoredValue | null {
  switch (kind) {
    case 'text': {
      if (!(value instanceof Uint8Array)) return null;
      const text = storedText(value.subarray(0, 4 * TEXT_MAX), TEXT_MAX);
      return text.length > 0 ? text : null;
    }
    case 'number': {
      const first = isTuple(value) && value.length ? value[0]! : value;
      return isInt(first) && first >= 0 && first < 2 ** 31 ? first : null;
    }
    case 'rationals': {
      if (!isTuple(value) || value.length !== 4) return null;
      if (!value.every((v) => validPair(v, false))) return null;
      return value.map((v) => rational(v as readonly LooseValue[])).join(' ');
    }
    default: {
      let pair = value;
      if (isTuple(pair) && pair.length && isTuple(pair[0]!)) pair = pair[0]!;
      return validPair(pair, kind === 'signed') ? rational(pair) : null;
    }
  }
}

/** `exif_rationals_text`: "n/d" ("n" when d is 0), several space-separated; any other shape as it is. */
function rationalsText(value: LooseValue): LooseValue | string {
  const pairs = isTuple(value) && value.length && isTuple(value[0]!) ? value : [value];
  if (!pairs.every((p) => isTuple(p) && p.length === 2 && p.every(isInt))) return value;
  return pairs.map((p) => rational(p as readonly LooseValue[])).join(' ');
}

/** `_stored_value`: a value outside `CAMERA_FIELDS`, or null to leave it out. */
function otherValue(value: LooseValue, kind: number | undefined): StoredValue | null {
  if (value instanceof Uint8Array) {
    const text = storedText(value, TEXT_MAX);
    return text || null;
  }
  if (kind === TYPE.RATIONAL || kind === TYPE.SRATIONAL) return asStored(rationalsText(value));
  return asStored(value);
}

function asStored(value: LooseValue | string): StoredValue {
  // The reader gives a rational only for the rational types, so what is left is an int or a flat tuple of ints
  return value as StoredValue;
}

/** `exif_data` for a block's read: JSON-safe, the same for an upload and a processed output. */
export function storedExif(exif: ExifRead): Record<string, StoredValue> {
  const fields: Record<string, StoredValue> = {};
  for (const name of ['0th', 'Exif', 'GPS'] as const satisfies readonly ReadIfd[]) {
    const known = TAGS[name];
    const types = exif.types[name];
    for (const [tag, value] of exif.ifds[name] ?? []) {
      const kind = types?.get(tag);
      if (NOT_STORED.has(tag) || kind === TYPE.IFD) continue;
      const field = FIELDS_BY_TAG.get(`${name}/${tag}`);
      let shaped = field ? fieldValue(field, value) : null;
      if (shaped === null) shaped = otherValue(value, kind);
      if (shaped !== null) fields[known.get(tag)!.name] = shaped;
    }
  }
  return fields;
}
