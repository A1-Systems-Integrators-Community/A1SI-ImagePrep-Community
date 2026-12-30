// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

export type Platform = 'macos' | 'windows' | 'linux';
export type Mode = 'light' | 'dark';

export const PLATFORMS: readonly Platform[] = ['macos', 'windows', 'linux'];

/** Development only: `localStorage` key that forces a platform (for screenshots). Absent from production builds. */
export const DEV_PLATFORM_KEY = 'imageprep_dev_platform';
/** Development only: `localStorage` key that forces the accent colour, a hex value. */
export const DEV_ACCENT_KEY = 'imageprep_dev_accent';

interface NavigatorLike {
  userAgent?: string;
  platform?: string;
  userAgentData?: { platform?: string };
}

function isPlatform(value: unknown): value is Platform {
  return typeof value === 'string' && (PLATFORMS as readonly string[]).includes(value);
}

/** The platform a user-agent string or `userAgentData.platform` names. Anything unknown is Linux (GNOME). */
export function platformFromNavigator(nav: NavigatorLike): Platform {
  const hint = (nav.userAgentData?.platform ?? '').toLowerCase();
  if (hint) {
    if (hint.startsWith('mac')) return 'macos';
    if (hint.startsWith('win')) return 'windows';
    if (hint.includes('linux') || hint.includes('chrome os') || hint.includes('android'))
      return 'linux';
  }
  const ua = (nav.userAgent ?? '').toLowerCase();
  // Android and ChromeOS UAs also say "Linux"; iPads say "Macintosh". Neither runs this app.
  if (ua.includes('windows')) return 'windows';
  if (ua.includes('macintosh') || ua.includes('mac os')) return 'macos';
  return 'linux';
}

/**
 * The platform the renderer runs on. In a development build (`import.meta.env.DEV`) the localStorage key
 * `imageprep_dev_platform` (`macos`, `windows` or `linux`) overrides it; a production build never reads it.
 */
export function detectPlatform(
  nav: NavigatorLike = typeof navigator === 'undefined' ? {} : (navigator as NavigatorLike),
): Platform {
  if (import.meta.env.DEV) {
    try {
      const forced = localStorage.getItem(DEV_PLATFORM_KEY);
      if (isPlatform(forced)) return forced;
    } catch {
      // storage blocked: no override
    }
  }
  return platformFromNavigator(nav);
}
