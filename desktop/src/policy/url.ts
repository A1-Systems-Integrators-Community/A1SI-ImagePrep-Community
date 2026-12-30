// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** A place in the web: an exact origin and the path prefix under it. */
export interface Location {
  /** `scheme://host[:port]`, no trailing slash, as `originOf` returns it. */
  origin: string;
  /** Starts and ends with `/`. */
  pathPrefix: string;
}

/**
 * `scheme://host[:port]` of an absolute URL, or null. Unlike `URL.origin`, it also works for the shell's own
 * `app://` scheme, for which Node answers the string "null".
 */
export function originOf(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  return parsed.host ? `${parsed.protocol}//${parsed.host}` : null;
}

export function isWithin(url: string, locations: readonly Location[]): boolean {
  const origin = originOf(url);
  if (origin === null) return false;
  const { pathname } = new URL(url);
  return locations.some((l) => l.origin === origin && pathname.startsWith(l.pathPrefix));
}
