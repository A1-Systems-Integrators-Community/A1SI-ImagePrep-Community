// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useRef } from 'react';
import { getShell, type ShellCommand } from '@/utils/desktopShell';

/**
 * Runs `handler` for each command of the desktop app's menu bar, while the caller is mounted. Mount
 * it only behind the session gate: a command chosen on the lock screen must do nothing, then or
 * later. In a browser there is no menu and this does nothing.
 */
export function useShellCommands(handler: (command: ShellCommand) => void): void {
  const latest = useRef(handler);
  useEffect(() => {
    latest.current = handler;
  }, [handler]);
  useEffect(() => getShell()?.onCommand?.((command) => latest.current(command)), []);
}
