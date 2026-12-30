// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The system accent colour, for the page. Chromium in Electron cannot read it (it answers a fixed blue for the CSS
 * keyword `AccentColor`), so the shell reads it from the OS and hands it over when the page asks: a string of the
 * form `#rrggbb` or nothing. Never a path, a name or anything else the OS might say.
 */

/**
 * `systemPreferences.getAccentColor()` answers `rrggbbaa` (no `#`); this takes that or `rrggbb`, with or without a
 * `#`, and returns `#rrggbb` only for an opaque colour. Anything else is not an accent the page can paint with.
 */
export function parseAccent(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const match = /^#?([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/.exec(raw);
  if (!match) return null;
  if (match[2] !== undefined && match[2].toLowerCase() !== 'ff') return null;
  return `#${match[1].toLowerCase()}`;
}
