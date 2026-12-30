// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
//
// The accent colour: the OS's where Chromium can read it, else the platform's standard default.
import { BLACK, WHITE, contrast, mix, parseColor, toHex } from './color';
import { DEV_ACCENT_KEY, type Mode, type Platform } from './platform';

/** The platform's standard accent when the OS gives none (macOS blue, Windows 11 blue, GNOME blue). */
export const DEFAULT_ACCENT: Record<Platform, Record<Mode, string>> = {
  macos: { light: '#007AFF', dark: '#0A84FF' },
  windows: { light: '#0067C0', dark: '#60CDFF' },
  linux: { light: '#1C71D8', dark: '#3584E4' },
};

/**
 * What Chromium answers for `AccentColor` when it does not expose the OS accent, which outside an installed web app is
 * always: Electron 45 returns it whatever macOS's accent is set to (measured 2026-12-16). It is not the user's colour.
 */
export const CHROMIUM_FIXED_ACCENT = '#0075FF';

/**
 * The OS accent through the CSS system colour `AccentColor`, as hex; null when the engine does not know the keyword,
 * answers something that is not an opaque colour or is Chromium's fixed one, or the platform has no accent to read. An accent change fires no event: callers read again on focus.
 */
export function readSystemAccent(platform: Platform, doc: Document = document): string | null {
  if (platform === 'linux') return null;
  if (import.meta.env.DEV) {
    try {
      const forced = localStorage.getItem(DEV_ACCENT_KEY);
      const parsed = forced ? parseColor(forced) : null;
      if (parsed) return toHex(parsed);
    } catch {
      // storage blocked
    }
  }
  const probe = doc.createElement('div');
  probe.style.backgroundColor = 'AccentColor';
  // Unknown keyword: the declaration is dropped.
  if (!probe.style.backgroundColor) return null;
  probe.style.display = 'none';
  doc.body.appendChild(probe);
  try {
    // A `display: none` element still resolves system colours.
    const parsed = parseColor(doc.defaultView?.getComputedStyle(probe).backgroundColor ?? '');
    if (!parsed || parsed.a !== 1) return null;
    const hex = toHex(parsed);
    return hex === CHROMIUM_FIXED_ACCENT ? null : hex;
  } finally {
    probe.remove();
  }
}

export interface AccentTones {
  /** The fill of primary controls. */
  main: string;
  hover: string;
  pressed: string;
  /** Readable text and icons on `main`, at least 4.5:1. */
  contrastText: string;
  /** Where the colour came from. */
  source: 'system' | 'default';
}

/** Text on a fill is white when 4.5:1 can be had by darkening the fill by at most this much, else black. */
const MAX_DARKEN = 0.15;

/** The fill, and the text colour that reads on it (WCAG 4.5:1), for an accent. */
export function accentFill(accent: string): { fill: string; text: string } {
  if (contrast(accent, WHITE) >= 4.5) return { fill: accent, text: WHITE };
  for (let amount = 0.01; amount <= MAX_DARKEN; amount += 0.01) {
    const darker = mix(accent, BLACK, amount);
    if (contrast(darker, WHITE) >= 4.5) return { fill: darker, text: WHITE };
  }
  // Black reads on every colour white cannot reach by darkening a little: contrast with black is at least 4.58 there.
  return { fill: accent, text: BLACK };
}

/**
 * The accent as a fill on `surface`: `system` (hex) or the platform default, with its text colour and hover and
 * pressed tones. The fill keeps the user's colour (a yellow accent stays yellow, with black text); only one that
 * would vanish into the surface is moved. Lines, rings and accent text go through `accentOnSurface`.
 */
export function resolveAccent(
  platform: Platform,
  mode: Mode,
  system: string | null,
  surface: string,
): AccentTones {
  const parsed = system ? parseColor(system) : null;
  const base = parsed && parsed.a === 1 ? toHex(parsed) : DEFAULT_ACCENT[platform][mode];
  // Against the surface: a very pale (light mode) or very dark (dark mode) accent is pulled toward the other end.
  const away = mode === 'light' ? BLACK : WHITE;
  let seen = base;
  for (let amount = 0.04; contrast(seen, surface) < 1.2 && amount <= 1; amount += 0.04) {
    seen = mix(base, away, amount);
  }
  const { fill, text } = accentFill(seen);
  const lighten = text === BLACK;
  return {
    main: fill,
    hover: lighten ? mix(fill, WHITE, 0.14) : mix(fill, BLACK, 0.1),
    pressed: lighten ? mix(fill, WHITE, 0.26) : mix(fill, BLACK, 0.2),
    contrastText: text,
    source: parsed && parsed.a === 1 ? 'system' : 'default',
  };
}

/**
 * The accent as text or a line on `surface`: `color` moved toward black or white until it has `min` contrast (4.5 for
 * text, 3 for a focus ring, a focused border or a checked box).
 */
export function accentOnSurface(color: string, surface: string, mode: Mode, min = 4.5): string {
  const away = mode === 'light' ? BLACK : WHITE;
  let out = color;
  for (let amount = 0.04; contrast(out, surface) < min && amount <= 1; amount += 0.04) {
    out = mix(color, away, amount);
  }
  return out;
}
