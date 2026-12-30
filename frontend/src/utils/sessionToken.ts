// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The local account's session token lives in sessionStorage and nowhere else: not in a store, not
 * in localStorage, never in a URL. A reload keeps it, and closing the window drops it. Where
 * storage is unavailable it is held in memory, so it lasts until the next reload.
 */
const STORAGE_KEY = 'imageprep.session';

let fallback: string | null = null;

export function getSessionToken(): string | null {
  try {
    return sessionStorage.getItem(STORAGE_KEY) ?? fallback;
  } catch {
    return fallback;
  }
}

export function setSessionToken(token: string): void {
  try {
    sessionStorage.setItem(STORAGE_KEY, token);
    fallback = null;
  } catch {
    fallback = token;
  }
}

export function clearSessionToken(): void {
  fallback = null;
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage unavailable: there was nothing in it.
  }
}
