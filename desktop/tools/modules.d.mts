// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** Who the app is: `build/identity.json`. */
export interface Identity {
  /** Where a person tells the app from others: installer, shortcut, menu bar, window title. Its data folder and its keychain entry follow it. */
  name: string;
  /** What a sentence calls it, in the texts that take the identity's fields (`terms.json`). The app's own messages say "ImagePrep". */
  shortName: string;
  /** The bundle's identifier on macOS; on Windows what the installer, the uninstaller and the taskbar know it by. */
  appId: string;
  /** Linux's executable, package and `.desktop` file, and the development engine's data folder. */
  linuxName: string;
  /** Windows' class for `.imageprep`: the app's own, because uninstalling deletes it. */
  windowsFileType: string;
  /**
   * macOS's `LSHandlerRank` for `.imageprep`. The format is open and other programs may read it, so `Default`: the app
   * opens the files and doesn't claim them (`Owner`).
   */
  macFileRank: string;
}

export function moduleFolder(src?: string): string | null;
export function identity(shell?: string): Identity;
export function generateIdentity(shell?: string): string;
export function generate(src?: string): string;
export function overlay(shell?: string): void;
