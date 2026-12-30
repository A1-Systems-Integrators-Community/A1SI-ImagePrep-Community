// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * How long an image link (`file_url`, `thumbnail_url`) surely works after the response that carried it.
 *
 * The API signs each link for 60 to 75 minutes (`TTL` and `WINDOW` in `engine/packages/library-api/src/file-urls.ts`). An image
 * that fails sooner is broken for another reason, and fetching its link again would not help. Five minutes short
 * of the hour leave room for a slow response.
 */
export const LINK_LIFETIME_MS = 55 * 60 * 1000;

/** True once links that arrived at `fetchedAt` (ms since the epoch) may have expired; false before any arrived. */
export function linksMayHaveExpired(fetchedAt: number | null, now: number = Date.now()): boolean {
  return fetchedAt !== null && now - fetchedAt >= LINK_LIFETIME_MS;
}
