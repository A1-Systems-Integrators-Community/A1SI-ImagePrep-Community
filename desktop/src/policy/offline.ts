// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Chromium's network goes nowhere. The CSP and the request filter don't see WebRTC: its IP handling policy
 * (`shell.ts`) stops UDP, but a TURN server is still reached over TCP and its name still looked up. So every connection
 * goes to a proxy that isn't there, and no name resolves. Main's own calls to the sidecar use Node, not Chromium.
 */
const NOWHERE = 'socks5://0.0.0.0:0';

/** Names the dev server is reached by; a rule, so they also hold for the IP literal. */
const RESOLVER_RULES = 'MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1';

/**
 * The switches to append before the app is ready. `loopback` is for dev mode, whose UI comes from the Vite server:
 * without it Chromium's loopback bypass is removed too, so a page can't probe this machine's ports either.
 */
export function offlineSwitches(loopback: boolean): [string, string][] {
  return [
    ['proxy-server', NOWHERE],
    ...(loopback ? [] : ([['proxy-bypass-list', '<-loopback>']] as [string, string][])),
    ['host-resolver-rules', RESOLVER_RULES],
  ];
}
