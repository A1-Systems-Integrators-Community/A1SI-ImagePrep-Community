// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The tag table (`tables.ts`) as look-ups: which tags each IFD defines, their names and their TIFF types.
import { TAG_TABLE } from './tables.js';

/** The IFDs of the table. */
export type IfdName = '0th' | 'Exif' | 'GPS' | 'Interop' | '1st';

export interface TagInfo {
  readonly name: string;
  readonly type: number;
}

function table(group: keyof typeof TAG_TABLE): ReadonlyMap<number, TagInfo> {
  return new Map(TAG_TABLE[group].map(([tag, name, type]) => [tag, { name, type }]));
}

const IMAGE = table('Image');

/** The tags by IFD: the 0th and 1st IFDs use the image's tags. */
export const TAGS: Readonly<Record<IfdName, ReadonlyMap<number, TagInfo>>> = {
  '0th': IMAGE,
  '1st': IMAGE,
  Exif: table('Exif'),
  GPS: table('GPS'),
  Interop: table('Interop'),
};

/** TIFF field types. */
export const TYPE = {
  BYTE: 1,
  ASCII: 2,
  SHORT: 3,
  LONG: 4,
  RATIONAL: 5,
  SBYTE: 6,
  UNDEFINED: 7,
  SSHORT: 8,
  SLONG: 9,
  SRATIONAL: 10,
  FLOAT: 11,
  DOUBLE: 12,
  IFD: 13,
  UTF8: 129,
} as const;

/** Tags with a role of their own. */
export const TAG = {
  ORIENTATION: 274,
  EXIF_POINTER: 34665,
  GPS_POINTER: 34853,
  INTEROP_POINTER: 40965,
  MAKER_NOTE: 37500,
  THUMBNAIL_OFFSET: 513,
  THUMBNAIL_LENGTH: 514,
} as const;
