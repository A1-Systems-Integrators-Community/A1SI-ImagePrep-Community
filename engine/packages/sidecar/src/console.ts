// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** stdout carries the `READY` line and nothing else: every console method writes to stderr instead. */
export function redirectConsole(
  target: Pick<Console, 'log' | 'info' | 'debug' | 'warn' | 'error'>,
  writeStderr: (text: string) => void,
): void {
  const write = (...parts: unknown[]) =>
    writeStderr(
      `${parts.map((part) => (typeof part === 'string' ? part : String(part))).join(' ')}\n`,
    );
  target.log = write;
  target.info = write;
  target.debug = write;
  target.warn = write;
  target.error = write;
}
