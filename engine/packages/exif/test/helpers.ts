// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Test helpers: hand-built EXIF blocks and the golden files.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * What a hostile block may cost: seconds are the failure, so the bound is far
 * above a plain run and still far below that, since CI runs under coverage, about ten times slower.
 */
export const BUDGET_MS = 2000;

export function golden<T>(name: string): T {
  return JSON.parse(
    readFileSync(fileURLToPath(new URL(`./golden/${name}`, import.meta.url)), 'utf8'),
  ) as T;
}

export const b64 = (text: string) => new Uint8Array(Buffer.from(text, 'base64'));

export {
  ARTIST,
  ascii,
  build,
  long,
  MAKE,
  MAKER_NOTE,
  offset,
  ORIENTATION,
  rational,
  short,
  undefinedValue,
  USER_COMMENT,
  XRESOLUTION,
  type Entry,
  type Value,
} from '@imageprep/testkit';
