// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Command-line switches a packaged app refuses to start with. The Electron fuses (electron-builder.json) already turn
 * off Node's inspector and `NODE_OPTIONS`; these are Chromium's, which no fuse covers. It detects rather than prevents:
 * some child processes may start before the main script runs.
 */
const REFUSED = [
  // Take away a sandbox, or put a child process inside one that has none
  'no-sandbox',
  'single-process',
  'disable-seccomp-filter-sandbox',
  'disable-gpu-sandbox',
  // Control of the page, or weaker rules inside it
  'remote-debugging-port',
  'remote-debugging-pipe',
  'disable-web-security',
  'js-flags',
  // Run another program as, or around, a child process
  'renderer-cmd-prefix',
  'utility-cmd-prefix',
  'zygote-cmd-prefix',
  'gpu-launcher',
  'browser-subprocess-path',
  // Write traffic or its keys to a file, or accept a bad certificate
  'log-net-log',
  'ssl-key-log-file',
  'ignore-certificate-errors',
  'ignore-certificate-errors-spki-list',
  // Keeps the profile's keys under a password everyone has (macOS)
  'use-mock-keychain',
  // Would win over the proxy that leads nowhere (`offline.ts`)
  'no-proxy-server',
  'proxy-pac-url',
  'proxy-auto-detect',
];

export function refusedSwitch(hasSwitch: (name: string) => boolean): string | null {
  return REFUSED.find(hasSwitch) ?? null;
}
