// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * What the shell keeps between launches beside the window's place (`window-state.ts`, whose file rules hold here too):
 * the appearance chosen in the app, so that the first thing drawn has it, and the folder each kind of file dialog was last
 * used in, since Electron opens every one of them in Downloads. The appearance is the app's; the folders are the profile's
 * (in its data folder), so that no profile shows where another's pictures are. What is read is never trusted, and the page
 * never hears of a folder.
 */
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { isDialogPath } from './bridge/validate';
import { isAppearance, type Appearance } from './frame';
import { load, save } from './window-state';

export const APPEARANCE_FILE = 'appearance.json';
export const FOLDERS_FILE = 'last-folders.json';

export function readAppearance(file: string): Appearance {
  const saved = (load(file) as { appearance?: unknown } | null)?.appearance;
  return isAppearance(saved) ? saved : 'system';
}

export function saveAppearance(file: string, appearance: Appearance): void {
  if (readAppearance(file) !== appearance) save(file, { appearance });
}

/** The dialogs that remember a folder of their own: `pictures`, `libraries`, `saved`, and any a module adds. */
export type FolderKind = string;

export interface LastFolders {
  /** Where to open; undefined for the system's own choice (none yet, or it is gone). */
  get(kind: FolderKind): Promise<string | undefined>;
  /** A dialog was closed with something chosen in `folder`. */
  used(kind: FolderKind, folder: string): void;
}

/** A folder on a server that is away would hold the dialog back. */
const PATIENCE_MS = 500;

/** Folders that are still being asked about: each holds one of Node's few file threads, so it is not asked again. */
const asked = new Set<string>();

export function isThere(folder: string, look: typeof stat = stat): Promise<boolean> {
  if (asked.has(folder)) return Promise.resolve(false);
  asked.add(folder);
  return Promise.race([
    look(folder)
      .then(
        (found) => found.isDirectory(),
        () => false,
      )
      .finally(() => asked.delete(folder)),
    new Promise<boolean>((resolve) => void setTimeout(() => resolve(false), PATIENCE_MS).unref()),
  ]);
}

/** With no file, they are remembered until the app ends. */
export function lastFolders(
  file?: string,
  there: (folder: string) => Promise<boolean> = isThere,
): LastFolders {
  const saved: unknown = file ? load(file) : null;
  const folders = new Map(Object.entries(saved !== null && typeof saved === 'object' ? saved : {}));
  return {
    async get(kind) {
      const folder: unknown = folders.get(kind);
      return isDialogPath(folder) && (await there(folder)) ? folder : undefined;
    },
    used(kind, folder) {
      if (folders.get(kind) === folder) return;
      folders.set(kind, path.normalize(folder));
      if (file) save(file, Object.fromEntries(folders));
    },
  };
}
