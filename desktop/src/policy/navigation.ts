// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** What the window may navigate to, load and ask for. */
import { isWithin } from './url';

export const isNavigationAllowed = isWithin;

/** Chromium's own schemes, which carry nothing off the machine. */
const INLINE_SCHEMES = ['data:', 'blob:'];

export interface RequestRules {
  /** http(s)/ws(s)/app origins the window may request. */
  origins: readonly string[];
  /** Developer tools resources: unpackaged builds only. */
  devtools: boolean;
}

/** The second wall behind the CSP: every request of the session, the main process's own included. */
export function isRequestAllowed(url: string, rules: RequestRules): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (INLINE_SCHEMES.includes(parsed.protocol)) return true;
  if (rules.devtools && parsed.protocol === 'devtools:') return true;
  return rules.origins.includes(`${parsed.protocol}//${parsed.host}`);
}

/** The app asks for no permission yet. Add one here, with its reason, when a feature needs it. */
const GRANTED_PERMISSIONS: readonly string[] = [];

export function isPermissionGranted(permission: string): boolean {
  return GRANTED_PERMISSIONS.includes(permission);
}
