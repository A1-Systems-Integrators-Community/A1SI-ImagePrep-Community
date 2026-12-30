// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { pageModule } from '@/modules';
import { useAuthStore } from '@/store/auth';
import { getSessionToken } from '@/utils/sessionToken';

/**
 * The desktop shell's preload bridge (`desktop/src/preload.ts`): calls that open a native dialog in the main process,
 * which talks to the API itself: it sends a chosen path, or streams a download to the chosen file. The page never sees
 * a path. Absent in a plain browser, where nothing can be imported or saved.
 */
export type ShellResult =
  | { kind: 'cancelled' }
  | { kind: 'error'; code: string; status?: number }
  | {
      kind: 'imported';
      imported: number;
      duplicates: number;
      refused: { name: string; code: string }[];
      /** Refused files that were counted but not named. */
      refusedMore?: number;
      /** A folder import: what was left out, by reason. */
      skipped?: Record<string, number>;
      /** Not imported: the folder holds a picture with the same content already. */
      alreadyPresent?: number;
      /** A later part failed; the counts above still happened. */
      error?: { code: string; status?: number };
      /** Cancel was pressed; the counts above are what was done before it took effect. */
      stopped?: 'cancelled';
    }
  | { kind: 'exported'; counts: Record<string, number>; bytes: number; missingFiles: number }
  /** A cancelled export: no file was written. */
  | { kind: 'export-cancelled' }
  | {
      kind: 'library-imported';
      counts: Record<string, number>;
      duplicates: number;
      skipped: Record<string, number>;
      stopped?: 'cancelled';
    }
  | { kind: 'saved'; bytes: number }
  | { kind: 'restored' };

/** A thing in the library to download; the shell builds the API path from it. */
export type DownloadRequest =
  | { kind: 'image' | 'variants' | 'batch' | 'job'; id: string }
  | { kind: 'platform'; id: string; platform: string };

/** The imports and exports that show how far they have got and can be cancelled; one runs at a time. */
export type TransferOperation =
  'import-images' | 'import-folder' | 'export-library' | 'import-library';

export interface TransferProgress {
  operation: TransferOperation;
  /** Files finished; while `total` is null, the pictures found so far. */
  done: number;
  total: number | null;
}

export interface ShellContext {
  sessionToken: string;
  organizationId: string;
}

/** What the menu bar can ask of the page (`desktop/src/commands.ts`): a name, nothing else. */
export type ShellCommand =
  | 'import-images'
  | 'import-folder'
  | 'new-batch'
  | 'new-folder'
  | 'export-library'
  | 'import-library'
  | 'open-library'
  | 'restore-backup'
  | 'settings'
  | 'lock'
  | 'toggle-sidebar'
  | 'go-images'
  | 'go-batches';

/** Where the engine stands (`desktop/src/sidecar/state.ts`). */
export type EngineState =
  | {
      status: 'opening';
      step: 'opening' | 'waiting' | 'checking' | 'backing_up' | 'upgrading';
    }
  | { status: 'ready' | 'restarting' | 'busy' | 'stopped' };

export interface ImageprepShell {
  /** Told where the engine stands at once, and whenever that changes; returns a function that stops. */
  onEngineState?(listener: (state: EngineState) => void): () => void;
  /** Listen to the menu bar; returns a function that stops listening. */
  onCommand?(listener: (command: ShellCommand) => void): () => void;
  /** Opens the application menu: the menu bar goes with the title bar on Windows and Linux. */
  popupMenu?(): Promise<void>;
  /**
   * The OS accent colour as `#rrggbb` (macOS and Windows; null elsewhere): Chromium in Electron cannot read it
   * itself. The page asks at start and when the window gets focus, since an accent change fires no event.
   */
  getAccent?(): Promise<string | null>;
  /** The app's appearance, so the window buttons and native menus match the page. */
  setTheme?(theme: 'light' | 'dark' | 'system'): Promise<void>;
  /** Listen to how far the running import or export has got (null: none runs); returns a function that stops. */
  onTransferProgress?(listener: (progress: TransferProgress | null) => void): () => void;
  /** Stops the import or export that is running; its call then answers with what was done. */
  cancelTransfer?(): Promise<boolean>;
  /** What a page before this one (it crashed, or was loaded again) was waiting for: answers when that ends. */
  resumeTransfer?(): Promise<{ operation: TransferOperation; result: ShellResult } | null>;
  importImages(options: ShellContext & { folderId?: string | null }): Promise<ShellResult>;
  importFolder(options: ShellContext & { folderId?: string | null }): Promise<ShellResult>;
  /** Imports what was just dropped on the window: the shell's preload has its paths, the page never does. */
  importDropped?(options: ShellContext & { folderId?: string | null }): Promise<ShellResult>;
  exportLibrary(options: ShellContext): Promise<ShellResult>;
  importLibrary(options: ShellContext): Promise<ShellResult>;
  /** Asks about a library file the system gave the app, if one waits; the page never hears its name. */
  importOpened?(options: ShellContext): Promise<ShellResult>;
  download(options: ShellContext & DownloadRequest): Promise<ShellResult>;
  restoreBackup(options: ShellContext): Promise<ShellResult>;
}

declare global {
  interface Window {
    imageprepShell?: ImageprepShell;
  }
}

/** The bridge, or null in a plain browser. */
export function getShell(): ImageprepShell | null {
  const shell = typeof window === 'undefined' ? undefined : window.imageprepShell;
  return shell && typeof shell.importImages === 'function' ? shell : null;
}

/** The session and organization a bridge call needs, or null while there is no session. */
export function shellContext(): ShellContext | null {
  const sessionToken = getSessionToken();
  const organizationId = useAuthStore.getState().orgId;
  // The API's organization id is a number (whatever the store's type says), and the shell takes only text.
  return sessionToken && organizationId
    ? { sessionToken, organizationId: String(organizationId) }
    : null;
}

/** What each code the bridge or the API gives means to a person. */
const MESSAGES: Record<string, string> = {
  // Library bundle
  exists: 'A file with that name already exists. Choose a new name.',
  schema_too_new: 'This was made by a newer version of ImagePrep. Update the app first.',
  insufficient_space: 'There is not enough free space on the disk.',
  inside_library: 'Choose a place outside ImagePrep’s own data folder.',
  bad_extension: 'The file must end in .imageprep.',
  invalid_archive: 'This file is not a valid ImagePrep library.',
  unknown_table: 'This file is not a valid ImagePrep library.',
  not_found: 'The file could not be found.',
  invalid_path: 'That location can’t be used.',
  // Importing a folder
  not_a_folder: 'That is not a folder.',
  folder_not_found: 'The folder you were importing into was deleted.',
  too_many_files: 'Pick at most 10,000 pictures at a time.',
  folder_too_large:
    'That folder holds too much to import at once. Choose a smaller folder, such as one inside it.',
  // Dropping onto the window
  nothing_dropped: 'What was dropped isn’t a file or folder on this computer.',
  too_many_folders: 'Drop at most 10 folders at a time.',
  too_many_locations: 'Drop from at most 10 network locations at a time.',
  // Restoring a backup
  not_a_backup: 'That file is not a sound backup from this library’s backups folder.',
  restore_failed: 'The restore did not work. Your library was not replaced.',
  // Downloads
  incomplete: 'The download did not finish. Try again.',
  unwritable: 'The file can’t be saved there. Choose another place.',
  session_expired: 'Your session ended. Sign in and try again.',
  // The path import's refusals, per file
  unreadable: 'The file can’t be read.',
  symlink: 'Shortcuts and links aren’t imported.',
  directory: 'Folders aren’t imported.',
  not_regular: 'Not an ordinary file.',
  changed: 'The file changed while it was being read.',
  import_failed: 'The file could not be imported.',
  invalid_filename: 'The file name can’t be used.',
  file_too_large: 'The file is too large.',
  unsupported_type: 'This kind of file isn’t supported.',
  invalid_image: 'The file isn’t a readable image.',
  decompression_bomb: 'The image is too large to open safely.',
  dimension_too_large: 'The image is too large.',
  invalid_dimensions: 'The image has no usable size.',
  exif_too_large: 'The information stored in the picture (EXIF) is too large to read.',
  too_many_pixels: 'The image has too many pixels.',
  parse_budget: 'The file took too long to read.',
  parse_failed: 'The file could not be read.',
  // The bridge's own
  refused: 'The app refused this request.',
  invalid_arguments: 'The request was not valid.',
  busy: 'ImagePrep is busy with something else, such as an import or export. Finish or cancel that first.',
  engine_restarted:
    'ImagePrep had to restart part of itself before this was finished. What was done is kept: start it again to do the rest.',
  engine_stopped: 'ImagePrep is closing.',
};

export function friendlyCode(code: string): string {
  return pageModule.messages?.[code] ?? MESSAGES[code] ?? 'It did not work.';
}
