// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The launch token reaches the engine only from the main process, on requests main makes itself (`sidecar/request.ts`).
 * The renderer never holds it, and nothing that leaves through Chromium's network carries it.
 */
export const LAUNCH_TOKEN_HEADER = 'X-ImagePrep-Launch-Token';
/** Headers only the main process may send, on requests it makes itself. A renderer's are always removed. */
export const MAIN_HEADER_PREFIX = 'x-imageprep-main-';

/** The headers a renderer's request may leave with: any launch-token or main-only one is removed. */
export function withoutTokens(headers: Readonly<Record<string, string>>): Record<string, string> {
  const token = LAUNCH_TOKEN_HEADER.toLowerCase();
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => {
      const lower = name.toLowerCase();
      return lower !== token && !lower.startsWith(MAIN_HEADER_PREFIX);
    }),
  );
}
