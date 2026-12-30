// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A folder import: the walk (`folder-scan.ts`), then each file through the path import, opened within the walked root.
// One bad file is counted and the next is tried; a full disk, a Cancel or a caller that has gone stops it. The answer is counts
// and a capped list of refused file names (never a folder), so its size doesn't grow with the folder.
import path from 'node:path';
import { scanFolder, type ScanLimits, type ScanSkip } from './folder-scan.js';
import { folderGone, importPath } from './import-paths.js';
import { UNTRACKED, type Tracker } from './transfers.js';
import type { LibraryContext } from './format.js';

/** Refused files named in the answer; the rest are only counted. */
export const MAX_REFUSED_NAMED = 100;
const MAX_NAME = 255;

export interface FolderImport {
  /** The files the walk picked out. */
  found: number;
  imported: number;
  duplicates: number;
  /** Not imported: a picture with the same content is in the destination folder already. */
  already_present: number;
  /** Names are file names alone, for the person who picked the folder. */
  refused: { name: string; code: string }[];
  refused_total: number;
  /** What the walk left out, by reason. */
  skipped: Partial<Record<ScanSkip, number>>;
  /**
   * Why files after the last one counted were not tried: a full disk, a Cancel (or the app closing), or the folder
   * they were going into being deleted.
   */
  stopped: 'insufficient_space' | 'cancelled' | 'folder_not_found' | null;
}

export async function importFolder(
  ctx: LibraryContext,
  input: {
    orgId: number;
    userId: number;
    folder: string;
    folderId: string | null;
    tagIds: number[];
    /** Progress, and whether to stop: a Cancel, or nobody waiting any more (the app is closing). */
    tracker?: Tracker;
    limits?: Partial<ScanLimits>;
  },
): Promise<FolderImport> {
  const tracker = input.tracker ?? UNTRACKED;
  tracker.report(0, null);
  const scanned = await scanFolder(input.folder, {
    dataDirs: ctx.dataDirs,
    extensions: new Set(ctx.kinds.flatMap((kind) => [...kind.extensions])),
    limits: input.limits,
    gone: () => tracker.cancelled(),
    onFound: (count) => tracker.report(count, null),
  });
  // A walk that was stopped has only part of the folder: none of it is imported.
  const walkStopped = tracker.cancelled();
  const result: FolderImport = {
    found: scanned.files.length,
    imported: 0,
    duplicates: 0,
    already_present: 0,
    refused: [],
    refused_total: 0,
    skipped: scanned.skipped,
    stopped: walkStopped ? 'cancelled' : null,
  };
  if (walkStopped) return result;
  tracker.report(0, scanned.files.length);
  for (const [index, file] of scanned.files.entries()) {
    if (tracker.cancelled()) {
      result.stopped = 'cancelled';
      break;
    }
    if (await folderGone(ctx, input.orgId, input.folderId)) {
      result.stopped = 'folder_not_found';
      break;
    }
    const one = await importPath(ctx, {
      orgId: input.orgId,
      userId: input.userId,
      index,
      path: file,
      within: scanned.root,
      folderId: input.folderId,
      tagIds: input.tagIds,
    });
    // deleted while this file was being stored: it is not this file that is at fault
    if (one.code === 'folder_not_found') {
      result.stopped = 'folder_not_found';
      break;
    }
    tracker.step();
    if (one.status === 'ok') {
      if (one.duplicate) result.duplicates += 1;
      else result.imported += 1;
      continue;
    }
    if (one.status === 'present') {
      result.already_present += 1;
      continue;
    }
    result.refused_total += 1;
    if (result.refused.length < MAX_REFUSED_NAMED) {
      result.refused.push({ name: path.basename(file).slice(0, MAX_NAME), code: one.code! });
    }
    // Every file after this one would be refused for the same reason.
    if (one.code === 'insufficient_space') {
      result.stopped = 'insufficient_space';
      break;
    }
  }
  return result;
}
