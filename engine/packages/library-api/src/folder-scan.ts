// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The walk of a folder import: which files under a folder the user picked are worth trying. The tree is hostile: no link
// is followed, no special file is taken, a folder is visited once, and the walk is bounded in entries, files and depth.
// It opens no file: the import that follows checks each one (`import-paths.ts`, `within` the folder's real path).
// Nothing here logs or throws a path.
import { lstat, opendir, realpath, stat } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import { insideDataDir, isDevicePath, isWithin } from '@imageprep/storage';
import { extensionOf } from './kinds.js';

/** The file types `sniffType` takes, by the names a camera or a browser gives them; the import checks the content. */
export const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.jpg',
  '.jpeg',
  '.jfif',
  '.png',
  '.webp',
  '.avif',
  '.tif',
  '.tiff',
]);

/** Folders the OS or a NAS keeps for itself, by name (case folded). */
const SYSTEM_FOLDERS: ReadonlySet<string> = new Set([
  '$recycle.bin',
  '$winreagent',
  '$windows.~bt',
  '$windows.~ws',
  'system volume information',
  'lost+found',
  '__macosx',
  '@eadir',
]);

/** macOS packages: folders the Finder shows as one file, holding an app's own copies and previews of pictures. */
const PACKAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.app',
  '.aplibrary',
  '.bundle',
  '.cocatalog',
  '.fcpbundle',
  '.framework',
  '.imovielibrary',
  '.lrdata',
  '.musiclibrary',
  '.photolibrary',
  '.photoslibrary',
  '.pkg',
  '.tvlibrary',
]);

export interface ScanLimits {
  /** Pictures taken. */
  files: number;
  /** Directory entries looked at, of any kind. */
  entries: number;
  /** Folders below the one picked. */
  depth: number;
}

export const SCAN_LIMITS: ScanLimits = {
  files: 10_000,
  entries: 100_000,
  depth: 32,
};

export type ScanSkip =
  | 'unsupported'
  | 'symlink'
  | 'not_regular'
  | 'unreadable'
  | 'too_deep'
  | 'inside_library'
  | 'system_folder'
  | 'package';

export interface ScanResult {
  /** The folder's real path: what every file must be opened within. */
  root: string;
  files: string[];
  /** Counts by reason, never names. Hidden files and folders are not counted. */
  skipped: Partial<Record<ScanSkip, number>>;
}

export type ScanCode =
  | 'invalid_path'
  | 'not_found'
  | 'unreadable'
  | 'not_a_folder'
  | 'inside_library'
  | 'folder_too_large';

export class ScanError extends Error {
  constructor(readonly code: ScanCode) {
    super(code);
    this.name = 'ScanError';
  }
}

const errnoCode = (error: unknown): ScanCode =>
  (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'not_found' : 'unreadable';

/** The folder the dialog named, resolved: the user chose it, so a link to a folder is followed here and nowhere below. */
async function rootOf(folder: string, dataDirs: readonly string[]): Promise<string> {
  if (folder === '' || folder.includes('\0') || !path.isAbsolute(folder)) {
    throw new ScanError('invalid_path');
  }
  if (folder.split(/[\\/]/).includes('..') || isDevicePath(folder)) {
    throw new ScanError('invalid_path');
  }
  let root: string;
  let isFolder: boolean;
  try {
    root = await realpath(folder);
    isFolder = (await stat(root)).isDirectory();
  } catch (error) {
    throw new ScanError(errnoCode(error));
  }
  if (!isFolder) throw new ScanError('not_a_folder');
  if (insideDataDir(root, dataDirs)) throw new ScanError('inside_library');
  return root;
}

type Kind = 'file' | 'folder' | 'symlink' | 'other' | 'unreadable';

/** What an entry is. A "link" is asked again with `lstat`: Windows reports every reparse point as one in a listing,
 *  a cloud folder's files that are not downloaded yet among them, and those are ordinary files and folders. */
async function kindOf(entry: Dirent, full: string): Promise<Kind> {
  if (entry.isFile()) return 'file';
  if (entry.isDirectory()) return 'folder';
  if (!entry.isSymbolicLink()) return 'other';
  try {
    const found = await lstat(full);
    if (found.isSymbolicLink()) return 'symlink';
    if (found.isFile()) return 'file';
    return found.isDirectory() ? 'folder' : 'other';
  } catch {
    return 'unreadable';
  }
}

const byName = (a: Dirent, b: Dirent): number => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * The picture files under `folder`, folder by folder in name order, a folder's own files before its subfolders'.
 * Past a limit on entries or files the whole folder is refused (`folder_too_large`): a part of a folder imported now
 * would be imported again, as duplicates, on the next try. A walk nobody waits for any more (`gone`) ends where it is.
 */
export async function scanFolder(
  folder: string,
  options: {
    dataDirs: readonly string[];
    /** The extensions of the modules' kinds of original, taken as the library's own are. */
    extensions?: ReadonlySet<string>;
    limits?: Partial<ScanLimits>;
    gone?: () => boolean;
    /** Told how many pictures it has found, after each folder. */
    onFound?: (count: number) => void;
  },
): Promise<ScanResult> {
  const limits = { ...SCAN_LIMITS, ...options.limits };
  const root = await rootOf(folder, options.dataDirs);
  const files: string[] = [];
  const skipped: ScanResult['skipped'] = {};
  const skip = (why: ScanSkip) => {
    skipped[why] = (skipped[why] ?? 0) + 1;
  };
  const seen = new Set<string>();
  let entries = 0;
  // Depth first, on a list of our own: the tree's depth never becomes the call stack's.
  const waiting: { dir: string; depth: number }[] = [{ dir: root, depth: 0 }];
  while (waiting.length > 0 && !options.gone?.()) {
    const { dir, depth } = waiting.pop()!;
    const listed: Dirent[] = [];
    try {
      // Asked again just before the listing: the folder may have been swapped for a link since its parent was read.
      const info = await lstat(dir, { bigint: true });
      if (!info.isDirectory() || !isWithin(root, await realpath(dir))) {
        skip('symlink');
        continue;
      }
      // The data folder can lie under the one picked (a home folder): the library never imports itself.
      if (insideDataDir(dir, options.dataDirs)) {
        skip('inside_library');
        continue;
      }
      if (info.ino !== 0n) {
        const key = `${info.dev}:${info.ino}`;
        if (seen.has(key)) continue;
        seen.add(key);
      }
      for await (const entry of await opendir(dir)) {
        entries += 1;
        if (entries > limits.entries) throw new ScanError('folder_too_large');
        listed.push(entry);
      }
    } catch (error) {
      if (error instanceof ScanError) throw error;
      // A folder the user can't read, or one that went away: the others are still imported.
      if (dir === root) throw new ScanError(errnoCode(error));
      skip('unreadable');
      continue;
    }
    const below: string[] = [];
    for (const entry of listed.sort(byName)) {
      // Dot files and folders, macOS's `._` companions among them: as a folder dropped on the window.
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      const kind = await kindOf(entry, full);
      if (kind === 'folder') {
        if (SYSTEM_FOLDERS.has(entry.name.toLowerCase())) skip('system_folder');
        else if (PACKAGE_EXTENSIONS.has(extensionOf(entry.name))) skip('package');
        else if (depth >= limits.depth) skip('too_deep');
        else below.push(full);
      } else if (kind === 'file') {
        const extension = extensionOf(entry.name);
        if (!IMAGE_EXTENSIONS.has(extension) && !options.extensions?.has(extension)) {
          skip('unsupported');
          continue;
        }
        if (files.length >= limits.files) throw new ScanError('folder_too_large');
        files.push(full);
      } else if (kind === 'symlink') skip('symlink');
      else if (kind === 'unreadable') skip('unreadable');
      else skip('not_regular');
    }
    for (const next of below.reverse()) waiting.push({ dir: next, depth: depth + 1 });
    options.onFound?.(files.length);
  }
  return { root, files, skipped };
}
