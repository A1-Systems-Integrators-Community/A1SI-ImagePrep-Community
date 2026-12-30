// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>
//
// Colour maths for the platform themes: parsing, WCAG contrast, mixing. Pure functions, no DOM.

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** `#rgb`, `#rrggbb`, `rgb(r, g, b)` or `rgba(r, g, b, a)` (comma or space separated); null for anything else. */
export function parseColor(value: string): Rgba | null {
  const text = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join('') : hex[1];
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
      a: 1,
    };
  }
  const fn = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(
    text,
  );
  if (!fn) return null;
  const alpha =
    fn[4] === undefined ? 1 : fn[4].endsWith('%') ? parseFloat(fn[4]) / 100 : parseFloat(fn[4]);
  const rgba = { r: +fn[1], g: +fn[2], b: +fn[3], a: alpha };
  if ([rgba.r, rgba.g, rgba.b, rgba.a].some((n) => Number.isNaN(n))) return null;
  if (rgba.r > 255 || rgba.g > 255 || rgba.b > 255 || rgba.a > 1) return null;
  return rgba;
}

export function toHex({ r, g, b }: Pick<Rgba, 'r' | 'g' | 'b'>): string {
  const part = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`.toUpperCase();
}

function rgbOf(color: string): Rgba {
  const parsed = parseColor(color);
  if (!parsed) throw new Error(`Not a colour: ${color}`);
  return parsed;
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function luminance(color: string): number {
  const { r, g, b } = rgbOf(color);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio, 1 to 21, of two opaque colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** `amount` (0 to 1) of `toward` mixed into `color`, as hex. */
export function mix(color: string, toward: string, amount: number): string {
  const a = rgbOf(color);
  const b = rgbOf(toward);
  const t = clamp(amount, 0, 1);
  return toHex({ r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t });
}

/** `color` at `alpha` as an `rgba()` string. */
export function withAlpha(color: string, alpha: number): string {
  const { r, g, b } = rgbOf(color);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** `color` laid over an opaque `base`, as hex (for checking an alpha surface). */
export function over(color: string, base: string): string {
  const c = rgbOf(color);
  const b = rgbOf(base);
  return toHex({
    r: c.r * c.a + b.r * (1 - c.a),
    g: c.g * c.a + b.g * (1 - c.a),
    b: c.b * c.a + b.b * (1 - c.a),
  });
}

export const WHITE = '#FFFFFF';
export const BLACK = '#000000';
