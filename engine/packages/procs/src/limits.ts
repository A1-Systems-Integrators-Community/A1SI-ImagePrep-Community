// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Every numeric cap is checked where it is compared: `rss > NaN` is false, so a NaN, missing or negative cap would
 * switch the limit off without a word. Fail closed instead.
 */
export function checkLimit(name: string, value: unknown): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${name} must be a positive finite number`);
  }
}

/** The same for a cap that may be left out (its default applies), but not set to nonsense. */
export function checkOptionalLimit(name: string, value: unknown): void {
  if (value !== undefined) checkLimit(name, value);
}
