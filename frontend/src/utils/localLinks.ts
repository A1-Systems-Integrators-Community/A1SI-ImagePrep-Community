// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The API builds its file links as absolute URLs from the Host it was reached on. The app reaches it through its own
 * origin (the desktop shell's `app://` handler, or the dev server's proxy), where the launch token is added, so a link
 * must stay on that origin: one that names the sidecar's loopback address would go around the token and, in the
 * packaged app, be blocked by the CSP. This turns such a link into the same path on the page's origin.
 */
const LOOPBACK_API_LINK = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(\/api\/.*)$/;

export function relativizeApiLinks<T>(value: T): T {
  if (typeof value === 'string') {
    const match = LOOPBACK_API_LINK.exec(value);
    return (match ? match[1] : value) as T;
  }
  if (Array.isArray(value)) return value.map((item) => relativizeApiLinks(item)) as T;
  if (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, relativizeApiLinks(item)]),
    ) as T;
  }
  return value;
}
