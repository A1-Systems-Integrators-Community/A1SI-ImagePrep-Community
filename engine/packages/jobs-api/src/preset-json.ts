// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Preset rows as the API shows them (whole, and the list's summary) and validated options as the row stores them
// (booleans 0 or 1, JSON as text).
import type { Selectable } from 'kysely';
import type { ProcessingProcessingpresetTable } from '@imageprep/db';
import { apiDate, parseJson, uuidOut } from '@imageprep/library-api';
import type { OptionField } from './option-parts.js';
import type { OptionRules } from './options.js';

export type PresetRow = Selectable<ProcessingProcessingpresetTable>;

/** The JSON columns and their empty values. */
const JSON_COLUMNS: Readonly<Record<string, unknown>> = {
  rotation_fill_color: [],
};

/** The boolean columns (every one NOT NULL). */
const BOOLEAN_COLUMNS = new Set([
  'is_system',
  'auto_orient',
  'rotation_expand',
  'flip_horizontal',
  'flip_vertical',
  'deskew',
  'auto_levels',
  'auto_contrast',
  'auto_white_balance',
  'histogram_equalization',
  'dehaze',
  'lens_ca_removal',
  'lens_vignette_correction',
  'lens_distortion_correction',
  'purple_fringe_removal',
  'despeckle',
  'dust_scratch_removal',
  'moire_removal',
  'descreen',
  'auto_trim',
  'remove_color_cast',
  'restore_faded',
  'binarize',
  'invert_negative',
  'circle_crop',
  'background_removal',
  'background_replacement',
  'film_grain',
  'film_grain_color',
  'red_eye_removal',
  'deconvolution_sharpen',
  'content_dewarp',
  'optimize_file_size',
  'quality_validation',
]);

/** Reads and writes a preset's option columns: the engine's, and `more`, the modules'. */
export function presetReader(more: readonly OptionField[]) {
  const booleans = new Set([
    ...BOOLEAN_COLUMNS,
    ...more.filter((field) => field.column === 'boolean').map((field) => field.name),
  ]);
  const json: Record<string, unknown> = { ...JSON_COLUMNS };
  for (const { name, column } of more) if (typeof column === 'object') json[name] = column.json;
  return {
    /** A column's value as the API shows it: booleans, parsed JSON, the rest as stored. */
    value(row: PresetRow, name: string): unknown {
      const value = (row as unknown as Record<string, unknown>)[name];
      if (booleans.has(name)) return value === 1 || value === true;
      if (name in json) return parseJson(value as string, json[name]);
      return value;
    },
    /** A validated value as the column stores it. */
    columnValue(name: string, value: unknown): unknown {
      if (booleans.has(name)) return value ? 1 : 0;
      if (name in json) return JSON.stringify(value);
      return value;
    },
  };
}

/** Every field of a preset, in response order. */
export function presetJson(row: PresetRow, rules: OptionRules) {
  const out: Record<string, unknown> = {
    id: uuidOut(row.id),
    organization: row.organization_id,
    name: row.name,
    is_system: row.is_system === 1,
    category: row.category,
    platform: row.platform,
  };
  for (const name of rules.names) out[name] = rules.value(row, name);
  out.created_at = apiDate(row.created_at);
  out.updated_at = apiDate(row.updated_at);
  return out;
}

/** A summary. */
export function presetListJson(row: PresetRow, rules: OptionRules) {
  const out: Record<string, unknown> = {
    id: uuidOut(row.id),
    name: row.name,
    is_system: row.is_system === 1,
    category: row.category,
    platform: row.platform,
    output_format: row.output_format,
    quality: row.quality,
    target_width: row.target_width,
    target_height: row.target_height,
    resize_mode: row.resize_mode,
    circle_crop: row.circle_crop === 1,
  };
  for (const name of rules.listed) out[name] = rules.value(row, name);
  out.created_at = apiDate(row.created_at);
  return out;
}
