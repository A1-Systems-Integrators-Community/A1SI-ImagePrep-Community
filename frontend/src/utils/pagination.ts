// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** Only the query of `next` matters; a path needs some origin to be parsed against. */
const ANY_ORIGIN = 'http://localhost';

/**
 * The `cursor` query parameter of a list's `next` link; null when there is no next page. The API
 * gives a whole URL, which `apiClient` turns into a path on the page's origin before any caller
 * sees it (`utils/localLinks.ts`), so both forms are read. Sending the link itself as `cursor` is
 * refused (404 "Invalid cursor"): every list that asks for a next page goes through this.
 */
export function extractCursor(next: string | null): string | null {
  if (!next) return null;
  return new URL(next, ANY_ORIGIN).searchParams.get('cursor');
}
