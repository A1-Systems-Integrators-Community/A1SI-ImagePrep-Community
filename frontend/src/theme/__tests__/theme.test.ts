// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ACCENT,
  accentFill,
  accentOnSurface,
  readSystemAccent,
  resolveAccent,
} from '../accent';
import { BLACK, WHITE, contrast, mix, over, parseColor, toHex, withAlpha } from '../color';
import { createPlatformTheme } from '../createPlatformTheme';
import { PALETTES } from '../palettes';
import {
  DEV_ACCENT_KEY,
  DEV_PLATFORM_KEY,
  PLATFORMS,
  detectPlatform,
  platformFromNavigator,
  type Mode,
  type Platform,
} from '../platform';

const MODES: Mode[] = ['light', 'dark'];
const COMBINATIONS = PLATFORMS.flatMap((p) => MODES.map((m) => [p, m] as const));

/** The accents macOS and Windows offer, and a few awkward ones. */
const ACCENTS = [
  '#007AFF',
  '#A550A7',
  '#F74F9E',
  '#FF5257',
  '#F7821B',
  '#FFC600',
  '#62BA46',
  '#8C8C8C',
  '#0078D4',
  '#FFB900',
  '#00B7C3',
  '#10893E',
  '#4C4A48',
  '#FFFFFF',
  '#000000',
];

const MAC = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Electron/45.0.0' };
const WIN = { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/45.0.0' };
const LINUX = { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Electron/45.0.0' };

afterEach(() => {
  localStorage.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('color', () => {
  it('parses hex, rgb and rgba', () => {
    expect(parseColor('#0af')).toEqual({ r: 0, g: 170, b: 255, a: 1 });
    expect(parseColor('rgb(0, 122, 255)')).toEqual({ r: 0, g: 122, b: 255, a: 1 });
    expect(parseColor('rgb(0 122 255 / 50%)')).toEqual({ r: 0, g: 122, b: 255, a: 0.5 });
    expect(parseColor('rgba(0, 0, 0, 0)')?.a).toBe(0);
  });

  it.each(['', 'AccentColor', 'red', '#12345', 'rgb(1, 2)', 'rgb(999, 0, 0)', 'rgb(., ., .)'])(
    'refuses %j',
    (value) => {
      expect(parseColor(value)).toBeNull();
    },
  );

  it('computes WCAG contrast', () => {
    expect(contrast(BLACK, WHITE)).toBeCloseTo(21, 5);
    expect(contrast(WHITE, WHITE)).toBeCloseTo(1, 5);
    expect(contrast('#767676', WHITE)).toBeCloseTo(4.54, 1);
  });

  it('mixes, composites and formats', () => {
    expect(mix(BLACK, WHITE, 0.5)).toBe('#808080');
    expect(over('rgba(0, 0, 0, 0.5)', WHITE)).toBe('#808080');
    expect(withAlpha('#007AFF', 0.5)).toBe('rgba(0, 122, 255, 0.5)');
    expect(toHex({ r: 0, g: 122, b: 255 })).toBe('#007AFF');
    expect(() => mix('nope', WHITE, 0.5)).toThrow();
  });
});

describe('detectPlatform', () => {
  it.each([
    [MAC, 'macos'],
    [WIN, 'windows'],
    [LINUX, 'linux'],
    [{ userAgentData: { platform: 'macOS' } }, 'macos'],
    [{ userAgentData: { platform: 'Windows' } }, 'windows'],
    [{ userAgentData: { platform: 'Linux' } }, 'linux'],
    [{ userAgentData: { platform: '' }, ...WIN }, 'windows'],
    [{ userAgentData: { platform: 'Unknown' }, ...MAC }, 'macos'],
    [{}, 'linux'],
  ])('%j is %s', (nav, expected) => {
    expect(platformFromNavigator(nav)).toBe(expected);
  });

  it('reads the real navigator by default', () => {
    expect(PLATFORMS).toContain(detectPlatform());
  });

  it.each(PLATFORMS)('takes the development override %s', (platform) => {
    localStorage.setItem(DEV_PLATFORM_KEY, platform);
    expect(detectPlatform(platform === 'macos' ? WIN : MAC)).toBe(platform);
  });

  it('ignores an override that is not a platform, or blocked storage', () => {
    localStorage.setItem(DEV_PLATFORM_KEY, 'beos');
    expect(detectPlatform(WIN)).toBe('windows');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(detectPlatform(WIN)).toBe('windows');
  });

  it('has no override in a production build', () => {
    vi.stubEnv('DEV', false);
    const get = vi.spyOn(Storage.prototype, 'getItem');
    localStorage.setItem(DEV_PLATFORM_KEY, 'linux');
    expect(detectPlatform(MAC)).toBe('macos');
    expect(get).not.toHaveBeenCalled();
  });
});

describe('readSystemAccent', () => {
  /** A document whose engine resolves `AccentColor` to `computed`, or does not know the keyword (null). */
  function doc(computed: string | null): Document {
    const probe = {
      style: {} as Record<string, string>,
      remove: vi.fn(),
    };
    if (computed === null) {
      Object.defineProperty(probe.style, 'backgroundColor', { get: () => '', set: () => {} });
    }
    return {
      createElement: () => probe,
      body: { appendChild: vi.fn() },
      defaultView: { getComputedStyle: () => ({ backgroundColor: computed }) },
    } as unknown as Document;
  }

  it('reads the resolved colour as hex', () => {
    expect(readSystemAccent('macos', doc('rgb(165, 80, 167)'))).toBe('#A550A7');
    expect(readSystemAccent('windows', doc('rgb(16, 137, 62)'))).toBe('#10893E');
  });

  it.each([null, 'rgba(0, 0, 0, 0)', 'rgba(0, 122, 255, 0.5)', 'AccentColor', ''])(
    'is null for %j',
    (computed) => {
      expect(readSystemAccent('macos', doc(computed))).toBeNull();
    },
  );

  it.each(['macos', 'windows'] as const)(
    "is null on %s for Chromium's fixed answer, so the platform default applies",
    (platform) => {
      expect(readSystemAccent(platform, doc('rgb(0, 117, 255)'))).toBeNull();
    },
  );

  it('is null without a window to resolve in', () => {
    const d = { ...doc('rgb(1, 2, 3)'), defaultView: null } as unknown as Document;
    expect(readSystemAccent('macos', d)).toBeNull();
  });

  it('is null on Linux, whatever Chromium says', () => {
    expect(readSystemAccent('linux', doc('rgb(0, 117, 255)'))).toBeNull();
  });

  it('takes the development override', () => {
    localStorage.setItem(DEV_ACCENT_KEY, '#E8590C');
    expect(readSystemAccent('macos', doc(null))).toBe('#E8590C');
  });

  it('ignores a bad override and blocked storage', () => {
    localStorage.setItem(DEV_ACCENT_KEY, 'orange-ish');
    expect(readSystemAccent('macos', doc(null))).toBeNull();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readSystemAccent('macos', doc('rgb(1, 2, 3)'))).toBe('#010203');
  });

  it('has no override in a production build', () => {
    vi.stubEnv('DEV', false);
    localStorage.setItem(DEV_ACCENT_KEY, '#E8590C');
    expect(readSystemAccent('macos', doc('rgb(1, 2, 3)'))).toBe('#010203');
  });
});

describe('accent', () => {
  it.each(COMBINATIONS)('%s %s falls back to the platform default without an OS accent', (p, m) => {
    const tones = resolveAccent(p, m, null, PALETTES[p][m].window);
    expect(tones.source).toBe('default');
    expect(tones.main).toBe(accentFill(DEFAULT_ACCENT[p][m]).fill);
  });

  it.each(['nonsense', 'rgba(0, 0, 0, 0)', ''])('falls back for %j', (value) => {
    expect(resolveAccent('macos', 'light', value, WHITE).source).toBe('default');
  });

  it('keeps an accent white text reads on', () => {
    expect(accentFill('#A550A7')).toEqual({ fill: '#A550A7', text: WHITE });
  });

  it('darkens macOS blue a little rather than putting black on it', () => {
    const { fill, text } = accentFill('#007AFF');
    expect(text).toBe(WHITE);
    expect(fill).not.toBe('#007AFF');
    expect(contrast(fill, WHITE)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps a light accent and puts black on it', () => {
    expect(accentFill('#60CDFF')).toEqual({ fill: '#60CDFF', text: BLACK });
    expect(accentFill('#FFC600')).toEqual({ fill: '#FFC600', text: BLACK });
  });

  it('picks readable text for any accent', () => {
    for (let r = 0; r < 256; r += 15) {
      for (let g = 0; g < 256; g += 15) {
        for (let b = 0; b < 256; b += 15) {
          const { fill, text } = accentFill(toHex({ r, g, b }));
          expect(contrast(fill, text)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('moves an accent that would vanish into the surface', () => {
    expect(contrast(resolveAccent('macos', 'light', WHITE, WHITE).main, WHITE)).toBeGreaterThan(
      1.15,
    );
    expect(contrast(resolveAccent('macos', 'dark', BLACK, BLACK).main, BLACK)).toBeGreaterThan(
      1.15,
    );
  });

  describe.each(COMBINATIONS)('%s %s', (p: Platform, m: Mode) => {
    const P = PALETTES[p][m];
    it.each(ACCENTS)('%s: button text reads at rest, hovered and pressed', (accent) => {
      const tones = resolveAccent(p, m, accent, P.window);
      expect(tones.source).toBe('system');
      for (const fill of [tones.main, tones.hover, tones.pressed]) {
        expect(contrast(fill, tones.contrastText)).toBeGreaterThanOrEqual(4.5);
      }
    });

    it.each(ACCENTS)('%s: accent text is 4.5:1 and accent lines 3:1', (accent) => {
      const { main } = resolveAccent(p, m, accent, P.window);
      for (const surface of [P.window, P.raised]) {
        expect(contrast(accentOnSurface(main, surface, m), surface)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(accentOnSurface(main, surface, m, 3), surface)).toBeGreaterThanOrEqual(3);
      }
    });
  });
});

describe.each(COMBINATIONS)('palette contrast: %s %s', (p, m) => {
  const P = PALETTES[p][m];
  const surfaces = [P.window, P.raised, P.sidebar, P.bar];

  it.each(surfaces)('body text is 4.5:1 on %s', (surface) => {
    expect(contrast(P.text, surface)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(P.textSecondary, surface)).toBeGreaterThanOrEqual(4.5);
  });

  it('text is 4.5:1 on a neutral button and on a hovered or selected row', () => {
    for (const bg of [
      P.control,
      P.controlHover,
      over(P.hover, P.raised),
      over(P.selected, P.sidebar),
    ]) {
      expect(contrast(P.text, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('input borders are 3:1 on the window and on a card', () => {
    expect(contrast(P.inputBorder, P.window)).toBeGreaterThanOrEqual(3);
    expect(contrast(P.inputBorder, P.raised)).toBeGreaterThanOrEqual(3);
  });

  it.each(['error', 'warning', 'success', 'info'] as const)(
    '%s is 4.5:1 as text on a card',
    (k) => {
      expect(contrast(P[k], P.raised)).toBeGreaterThanOrEqual(4.5);
    },
  );

  it.each(['error', 'warning', 'success', 'info'] as const)(
    '%s is 3:1 as large text on the window',
    (k) => {
      expect(contrast(P[k], P.window)).toBeGreaterThanOrEqual(3);
    },
  );
});

describe('createPlatformTheme', () => {
  it.each(COMBINATIONS)(
    '%s %s acts like a desktop app: the arrow, no bounce, no selecting chrome',
    (p, m) => {
      const theme = createPlatformTheme(p, m);
      const base = theme.components?.MuiCssBaseline?.styleOverrides as Record<string, unknown>;
      expect(base.html).toMatchObject({ overscrollBehavior: 'none' });
      const chrome = Object.entries(base).find(
        ([selector]) => selector.includes('[role="tab"]') && selector.includes('nav'),
      );
      expect(chrome?.[1]).toMatchObject({ cursor: 'default', userSelect: 'none' });
      // MUI's buttons set their own cursor, so the override is on the component
      expect(theme.components?.MuiButtonBase?.styleOverrides?.root).toMatchObject({
        cursor: 'default',
      });
    },
  );

  it.each(COMBINATIONS)('%s %s is a valid MUI theme on its palette', (p, m) => {
    const theme = createPlatformTheme(p, m);
    const P = PALETTES[p][m];
    expect(theme.palette.mode).toBe(m);
    expect(theme.palette.background).toMatchObject({ default: P.window, paper: P.raised });
    expect(theme.palette.text.primary).toBe(P.text);
    expect(theme.shadows).toHaveLength(25);
    expect(theme.spacing(1)).toBe('8px');
    expect(contrast(theme.palette.text.accent, P.raised)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(theme.palette.text.accent, P.window)).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ['macos', /^-apple-system/, 6],
    ['windows', /^"Segoe UI Variable/, 4],
    ['linux', /^Cantarell/, 6],
  ] as const)('%s uses its font and control radius', (p, font, radius) => {
    const theme = createPlatformTheme(p, 'light');
    expect(theme.typography.fontFamily).toMatch(font);
    expect(theme.typography.fontFamily).not.toContain('Roboto');
    expect(theme.shape.borderRadius).toBe(radius);
  });

  it('uses the OS accent as the primary colour', () => {
    expect(createPlatformTheme('macos', 'light', '#A550A7').palette.primary.main).toBe('#A550A7');
    expect(createPlatformTheme('windows', 'dark', '#FFB900').palette.primary).toMatchObject({
      main: '#FFB900',
      contrastText: BLACK,
    });
  });

  it('carries neither brand colour', () => {
    for (const [p, m] of COMBINATIONS) {
      const text = JSON.stringify(createPlatformTheme(p, m)).toUpperCase();
      expect(text).not.toContain('#1C3856');
      expect(text).not.toContain('#056DA8');
    }
  });
});
