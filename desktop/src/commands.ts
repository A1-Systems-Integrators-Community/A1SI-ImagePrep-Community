// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * What the menu bar may ask of the page, and main when a library file was opened (`open-library`): a closed set of names
 * (a module adds its own, `views` in `modules.ts`), never an argument. The page does what
 * its own buttons would do, so this gives it nothing new. `preload.ts` repeats the names (a sandboxed
 * preload can't import; a unit test compares them).
 */
import { originOf } from './policy/url';

export const COMMAND_CHANNEL = 'imageprep:command';

export const COMMANDS = [
  'import-images',
  'import-folder',
  'new-batch',
  'new-folder',
  'export-library',
  'import-library',
  'open-library',
  'restore-backup',
  'settings',
  'lock',
  'toggle-sidebar',
  'go-images',
  'go-batches',
] as const;

export type Command = (typeof COMMANDS)[number];

/** The parts of the app's window a command is sent through. */
export interface CommandTarget {
  isDestroyed(): boolean;
  webContents: {
    mainFrame: { url: string };
    send(channel: string, payload: unknown): void;
  };
}

/**
 * Sends to the app's own page and nowhere else: not to another window (the Linux Terms window shares
 * the menu), not after the window has gone, and not while it shows anything but the app. `send`
 * reaches the main frame alone. What can't be delivered is dropped rather than kept for later.
 */
export function sendToApp(
  window: CommandTarget | null,
  allowedOrigins: readonly string[],
  channel: string,
  payload: unknown,
): void {
  try {
    if (!window || window.isDestroyed()) return;
    const origin = originOf(window.webContents.mainFrame.url);
    if (origin === null || !allowedOrigins.includes(origin)) return;
    window.webContents.send(channel, payload);
  } catch {
    // A page that is crashed or reloading has no frame to read or send to.
  }
}

/** Sends a menu command to the app's own page (`sendToApp`). */
export function sendCommand(
  window: CommandTarget | null,
  allowedOrigins: readonly string[],
  command: string,
): void {
  sendToApp(window, allowedOrigins, COMMAND_CHANNEL, command);
}
