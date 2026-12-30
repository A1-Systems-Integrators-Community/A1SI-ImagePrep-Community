// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A module made up for these tests, to hold the option rules to what they promise one (`src/option-parts.ts`): `stamp`, a
// switch the list of presets shows; `stamp_style`, an object it cleans; `stamp_text`, a plain text.
import { HttpError } from '@imageprep/contract';
import { withMigrations } from '@imageprep/db';
import { invalid, type OptionPart, type OptionValues } from '../src/index.js';

/** The engine's tables with the module's columns. */
export const STAMP_MIGRATIONS = withMigrations([
  {
    id: 'stamp_0001_options',
    sql: `
alter table processing_processingpreset add column stamp bool not null default 0;
alter table processing_processingpreset add column stamp_style text not null default '{}';
alter table processing_processingpreset add column stamp_text varchar(20) not null default '';`,
  },
]);

/** Known keys only, the ink in lower case. */
function styleOf(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw invalid('stamp_style must be an object.');
  const { ink, ...rest } = value as { ink?: unknown };
  if (Object.keys(rest).length) throw invalid('stamp_style knows ink only.');
  if (ink === undefined || ink === '') return {};
  if (typeof ink !== 'string') throw invalid('stamp_style.ink must be a colour.');
  return { ink: ink.toLowerCase() };
}

/** Each call of the module's check: the values, and those before them. */
export type Checked = [OptionValues, OptionValues | undefined][];

/** The options; the module has no gold ink. */
export const stamps = (checked: Checked = []): OptionPart => ({
  fields: [
    {
      name: 'stamp',
      preset: { kind: { type: 'bool' } },
      job: { kind: { type: 'bool' }, default: () => false },
      default: false,
      column: 'boolean',
      listed: true,
    },
    {
      name: 'stamp_style',
      preset: { kind: { type: 'json' }, method: styleOf },
      job: { kind: { type: 'json' }, default: () => ({}), method: styleOf },
      default: {},
      column: { json: {} },
    },
    {
      name: 'stamp_text',
      preset: { kind: { type: 'char', max: 20, blank: true } },
      job: { kind: { type: 'char', max: 20, blank: true }, default: () => '' },
      default: '',
    },
  ],
  check(values, before) {
    checked.push([values, before]);
    if ((values.stamp_style as { ink?: string } | undefined)?.ink === 'gold')
      throw new HttpError(409, 'stamp_refused', 'There is no gold ink.', { ink: 'gold' });
  },
  importCode: 'stamp_skipped',
});
