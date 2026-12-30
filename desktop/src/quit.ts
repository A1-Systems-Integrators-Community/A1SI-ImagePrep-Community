// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The `will-quit` handler. Quitting waits for the sidecar to stop, and keeps waiting: a second Cmd-Q while it stops
 * would otherwise end this process and leave the sidecar running.
 */
export function holdQuitUntilStopped(
  /** How to stop what is running, or null when nothing is. */
  stopper: () => (() => Promise<void>) | null,
  quit: () => void,
): (event: { preventDefault(): void }) => void {
  let state: 'running' | 'stopping' | 'stopped' = 'running';
  return (event) => {
    if (state === 'stopped') return;
    if (state === 'running') {
      const stop = stopper();
      if (!stop) return;
      state = 'stopping';
      void stop().finally(() => {
        state = 'stopped';
        quit();
      });
    }
    event.preventDefault();
  };
}
