// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The processing options a module adds to the engine's own: how a preset and a new job read them, what they are
// when nobody sets them, and how the preset's row holds them (a column of the module's own, `HostModule.migrations`). They
// are frozen in a job's snapshot as the engine's own are, and the module's steps read them there.
import type { FieldSpec } from './options-fields.js';

type Spec = Omit<FieldSpec, 'name'>;

export interface OptionField {
  readonly name: string;
  /** How a preset's request reads it, and a new job's. */
  readonly preset: Spec;
  readonly job: Spec;
  /** What a job without a preset holds when the request leaves it out. */
  readonly default: unknown;
  /** How the column holds it, when not as it is: a boolean as 0 or 1, JSON as text (`empty` when that is unreadable). */
  readonly column?: 'boolean' | { readonly json: unknown };
  /** The list of presets shows it too. */
  readonly listed?: boolean;
}

/** Options by name, as the API shows them. */
export type OptionValues = Readonly<Record<string, unknown>>;

export interface OptionPart {
  readonly fields: readonly OptionField[];
  /** A module may refuse a value: it throws an `HttpError`. `values` are the new ones, `before` those an edit changes. */
  check?(values: OptionValues, before?: OptionValues): void;
  /** The code a preset of a `.imageprep` file is skipped under when `check` refuses it; without one, `invalid_preset`. */
  readonly importCode?: string;
}
