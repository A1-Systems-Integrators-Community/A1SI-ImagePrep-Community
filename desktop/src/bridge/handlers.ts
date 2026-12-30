// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The bridge calls. Each one checks who is asking, validates what the page sent, opens the native dialog (the only
 * source of a path), calls the sidecar with the main token, and returns counts and codes: never a path, a token or a
 * server message.
 *
 * The four imports and exports run one at a time. Main names each operation to the engine, asks how far it
 * has got and tells the page, and passes a Cancel on. The call that does the work stays open until the engine has
 * stopped and cleaned up, so the bridge stays busy that long too.
 */
import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import {
  insideFolder,
  openDownload,
  suggestedName,
  writeFailure,
  type Downloader,
  type DownloadSource,
} from './download';
import type { SidecarSession } from '../sidecar/supervisor';
import type { CallTools, ShellModule } from '../modules';
import { originOf } from '../policy/url';
import { neverSent } from '../sidecar/request';
import {
  callSidecar,
  callTransfer,
  UNTIMED,
  type CallLimit,
  type MainCall,
  type MainResponse,
  type TransferCall,
} from './main-call';
import { look, type Asked, type NotOpened, type OpenedFiles } from '../opened';
import type { TransferOperation, TransferProgress } from './progress';
import {
  isDialogPath,
  isDroppedPath,
  isNetworkPath,
  shareRoot,
  withoutHidden,
  type ImportImagesOptions,
  parseContext,
  parseDownload,
  parseImportImages,
  type CallContext,
} from './validate';

export interface Dialogs {
  /** Null when the user cancels. */
  pickImages(): Promise<string[] | null>;
  /** One file for a call a module adds. */
  pickFile(ask: FileAsk): Promise<string | null>;
  /** A folder to import whole. */
  pickFolder(): Promise<string | null>;
  /**
   * What was dropped is a folder, or is on the network: the person sees each full path and says whether to import it.
   * Cancel is the default.
   */
  confirmDrop(kind: 'folders' | 'network', paths: readonly string[]): Promise<boolean>;
  pickExportTarget(): Promise<string | null>;
  pickLibraryFile(): Promise<string | null>;
  /** A library file the system gave the app: whether to import it. Cancel is the default. */
  confirmLibrary(library: OpenedLibrary): Promise<boolean>;
  /** Why that file is not opened. */
  openFailed(name: string, why: NotOpened | 'busy'): Promise<void>;
  pickSaveTarget(suggested: string): Promise<string | null>;
  /** A backup to restore, the dialog opened in `folder`. */
  pickBackup(folder: string): Promise<string | null>;
  confirmRestore(name: string): Promise<boolean>;
  /** Told before the app restarts: the backup is back, or the library is unchanged. */
  restoreDone(restored: boolean): Promise<void>;
  /** The engine gave up; `canRestore` adds "Restore a Backup…" (`recovery.ts`). */
  engineFailed(message: string, canRestore: boolean): Promise<'retry' | 'restore' | 'quit'>;
  /** The page's process died (`page-crash.ts`). */
  pageFailed(): Promise<'reload' | 'quit'>;
  /** The page hangs; the dialog closes by itself, as "wait", once `answered` says that it no longer does. */
  pageStuck(answered: AbortSignal): Promise<'wait' | 'reload'>;
}

export interface FileAsk {
  title: string;
  filters: { name: string; extensions: string[] }[];
  /** Its last folder is kept under this name. Until there is one it opens in `home`, a folder of the system's. */
  folder: string;
  home: string;
}

export interface IpcEventLike {
  sender: { id: number; mainFrame: unknown };
  senderFrame: { url: string } | null;
}

export interface BridgeDeps {
  /** The origins whose own page may call: `app://imageprep` or the dev server. */
  allowedOrigins: readonly string[];
  windowId: () => number;
  session: () => SidecarSession | null;
  /** The engine as soon as there is one; null once the app is closing. */
  ready: () => Promise<SidecarSession | null>;
  dialogs: Dialogs;
  call?: MainCall;
  /** Tells the page how far the running import or export has got; null when none runs any more. */
  progress?: (state: TransferProgress | null) => void;
  transferCall?: TransferCall;
  /** How often the engine is asked how far it has got (`PROGRESS_MS`). */
  progressMs?: number;
  /** The profile's data folder: its `backups` folder is offered to a restore. */
  dataDir: string;
  /** What no download may go inside: the whole of the app's own folder, other profiles included. */
  appFolder: string;
  /** Restarts the app after a restore, or a restore that failed: the engine's database handle is closed. */
  restart: () => void;
  open?: Downloader;
  /**
   * A result the person has to see (an error, or less than was asked for) is about to be told to the page: the shell
   * brings back a window that waits in the tray, so that the app doesn't quit over it.
   */
  unseen?: () => void;
  /**
   * Whether a dropped path is a folder. A link to one is not: it goes with the files, which the engine refuses
   * ("Import folder…" follows the folder it was given).
   */
  isFolder?: (path: string) => Promise<boolean>;
  /** Whose paths a drop has (tests; else this system's). */
  platform?: NodeJS.Platform;
  /** Library files the system gave the app (`opened.ts`). */
  opened?: OpenedFiles;
  /** The open profile's name, once there are more than one: where such a file goes. */
  profile?: string;
  /** What a module adds (`modules.ts`). */
  module?: ShellModule;
}

/** What the person is asked about, as it is shown: no hidden or direction characters. */
export interface OpenedLibrary {
  name: string;
  folder: string;
  bytes: number;
  /** How many more came with it and were left. */
  others: number;
  profile?: string;
}

export interface RefusedFile {
  /** The file's name only, never its folder. */
  name: string;
  code: string;
}

export type BridgeResult =
  | { kind: 'cancelled' }
  | { kind: 'error'; code: string; status?: number }
  | {
      kind: 'imported';
      imported: number;
      duplicates: number;
      refused: RefusedFile[];
      /** Refused files past `MAX_REFUSED_NAMED`, counted but not named. */
      refusedMore?: number;
      /** A folder import: what the walk left out, by reason. */
      skipped?: Record<string, number>;
      /** Not imported: the destination folder holds a picture with the same content already. */
      alreadyPresent?: number;
      /** The engine stopped before the last file: the counts stand, and this is why the rest didn't go. */
      error?: { code: string };
      /** The person pressed Cancel: the counts are what was imported before it took effect. */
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

/** What the confirm dialog says a restore brings back: the account's secrets are in the database too. */
export function restoreWarning(name: string): string {
  return [
    name,
    'Your library’s records go back to that time: images added since are no longer listed.',
    'So do your password and recovery code: the ones you had then are the ones that work afterwards (none, if you had not set a password yet).',
    'The current database is kept in the backups folder. ImagePrep restarts afterwards.',
  ].join('\n\n');
}

/** The files of one "Import images…", all sent in one request (the engine's `MAX_PATHS`). */
export const MAX_IMPORT_FILES = 10_000;
/** The answer to it has a line a file: about 1 MB at the limit, so more than other answers may be. */
export const MAX_IMPORT_RESPONSE = 4 * 1024 * 1024;
/** Refused files a folder import's answer may name. */
const MAX_NAMED = 500;
/** Folders one drop may hold: each is a walk of its own. */
export const MAX_DROPPED_FOLDERS = 10;
/** How often progress is asked for: often enough to see it move, rare enough to cost nothing. */
export const PROGRESS_MS = 500;
/** Downloads streaming at once; a page script can't open any number of them. */
export const MAX_DOWNLOADS = 4;
const CODE = /^[a-z][a-z0-9_]{0,63}$/;
const error = (code: string, status?: number): Extract<BridgeResult, { kind: 'error' }> =>
  status === undefined ? { kind: 'error', code } : { kind: 'error', code, status };

export function codeOf(body: unknown): string {
  const code = typeof body === 'object' && body !== null ? (body as { code?: unknown }).code : null;
  return typeof code === 'string' && CODE.test(code) ? code : 'failed';
}

function counts(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (typeof value !== 'object' || value === null) return out;
  for (const [key, count] of Object.entries(value).slice(0, 50)) {
    if (CODE.test(key) && typeof count === 'number' && Number.isFinite(count)) out[key] = count;
  }
  return out;
}

const whole = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

const cancelled = (body: unknown): boolean =>
  typeof body === 'object' &&
  body !== null &&
  (body as { stopped?: unknown }).stopped === 'cancelled';

/** What an import's answer says stopped it: a Cancel is what was asked for; anything else is an error. */
function stoppedBy(body: unknown): {
  stopped?: 'cancelled';
  error?: { code: string };
} {
  if (cancelled(body)) return { stopped: 'cancelled' };
  const stopped = (body as { stopped?: unknown } | null)?.stopped;
  return typeof stopped === 'string' && CODE.test(stopped) ? { error: { code: stopped } } : {};
}

/** The import or export that is running. */
interface Running {
  /** Names the operation to the engine; never the page's. */
  id: string;
  /** Null: over in a moment, so it shows no progress and takes no Cancel (a call a module adds). */
  operation: TransferOperation | null;
  /** Cancel was pressed: no further request goes out, and the engine is told until it has it. */
  cancel: boolean;
  told: boolean;
  /** What the page was last told, so that nothing is said twice. */
  said?: string;
  /** How far it was then, for a page loaded since. */
  at?: { done: number; total: number | null };
  /** How it ends. */
  ended?: Promise<BridgeResult>;
}

/** An import or export whose page died or was loaded again: what a new page is told. */
export interface Resumed {
  operation: TransferOperation;
  result: BridgeResult;
}

export function safeName(file: string): string {
  const base = path.basename(file.replaceAll('\\', '/'));
  return withoutHidden(base).slice(0, 255);
}

/** A dropped path as a dialog shows it: no hidden or direction characters, and both ends of a long one. */
export function shownPath(file: string): string {
  const clean = withoutHidden(file);
  return clean.length <= 200 ? clean : `${clean.slice(0, 99)}…${clean.slice(-100)}`;
}

const isDirectory = (file: string): Promise<boolean> =>
  lstat(file).then(
    (stats) => stats.isDirectory(),
    () => false,
  );

type Imported = Extract<BridgeResult, { kind: 'imported' }>;

/** The counts of two parts of one drop. */
function together(first: Imported, next: Imported): Imported {
  const named = [...first.refused, ...next.refused];
  const more =
    (first.refusedMore ?? 0) + (next.refusedMore ?? 0) + Math.max(0, named.length - MAX_NAMED);
  const present = (first.alreadyPresent ?? 0) + (next.alreadyPresent ?? 0);
  const skipped = { ...first.skipped };
  for (const [reason, count] of Object.entries(next.skipped ?? {})) {
    skipped[reason] = (skipped[reason] ?? 0) + count;
  }
  return {
    kind: 'imported',
    imported: first.imported + next.imported,
    duplicates: first.duplicates + next.duplicates,
    refused: named.slice(0, MAX_NAMED),
    ...(present > 0 ? { alreadyPresent: present } : {}),
    ...(more > 0 ? { refusedMore: more } : {}),
    ...(Object.keys(skipped).length > 0 ? { skipped } : {}),
    ...(next.error ? { error: next.error } : {}),
    ...(next.stopped ? { stopped: next.stopped } : {}),
  };
}

/** Whether a result says that something didn't go as asked. */
export function needsSeeing(result: BridgeResult): boolean {
  switch (result.kind) {
    case 'error':
      return true;
    case 'imported':
      return Boolean(
        result.error || result.stopped || result.refused.length > 0 || result.refusedMore,
      );
    case 'library-imported':
      return result.stopped !== undefined;
    case 'exported':
      return result.missingFiles > 0;
    default:
      return false;
  }
}

/** The engine's refusals of one folder (`folder-scan.ts`), which say nothing about the next. */
const FOLDER_REFUSALS: ReadonlySet<string> = new Set([
  'invalid_path',
  'not_found',
  'unreadable',
  'not_a_folder',
  'inside_library',
  'folder_too_large',
]);

const nothingImported: Imported = { kind: 'imported', imported: 0, duplicates: 0, refused: [] };

/** The caller must be the app's own main frame in the app's window. */
export function isFromApp(
  event: IpcEventLike,
  windowId: number,
  allowedOrigins: readonly string[],
): boolean {
  if (event.sender.id !== windowId) return false;
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return false;
  const origin = originOf(event.senderFrame.url);
  return origin !== null && allowedOrigins.includes(origin);
}

/** A refused file as the page is told of it: its name, never its folder, and a code. */
function refusedFile(file: string | undefined, code: unknown): RefusedFile {
  return {
    name: file ? safeName(file) : '',
    code: typeof code === 'string' && CODE.test(code) ? code : 'failed',
  };
}

export function createBridge(deps: BridgeDeps) {
  const call = deps.call ?? callSidecar;
  const fromApp = (event: IpcEventLike): boolean =>
    isFromApp(event, deps.windowId(), deps.allowedOrigins);

  async function send(
    context: CallContext,
    route: string,
    body: unknown,
    limit?: CallLimit,
  ): Promise<MainResponse | Extract<BridgeResult, { kind: 'error' }>> {
    for (;;) {
      const session = deps.session() ?? (await deps.ready());
      if (!session) return error('engine_stopped');
      try {
        return await call(session, context, route, body, ...(limit ? [limit] : []));
      } catch (failure) {
        if (neverSent(failure)) {
          // It began nothing: asked again, of this engine or the next
          await new Promise((resolve) => setTimeout(resolve, 200));
          continue;
        }
        // It ended with the work half done: what it had finished is kept, and only the person can say to go on
        return error('engine_restarted');
      }
    }
  }

  const isResult = (value: MainResponse | BridgeResult): value is BridgeResult => 'kind' in value;

  const askTransfer = deps.transferCall ?? callTransfer;

  /** Told before the work is let go of: the tray must not see an idle app with a failure still unshown. */
  function told(result: BridgeResult): BridgeResult {
    if (needsSeeing(result)) deps.unseen?.();
    return result;
  }

  function say(running: Running, done: number, total: number | null): void {
    if (running.operation === null) return;
    const said = `${running.operation}/${done}/${total}`;
    if (running.said === said) return;
    running.said = said;
    running.at = { done, total };
    deps.progress?.({ operation: running.operation, done, total });
  }

  async function tellCancel(running: Running): Promise<void> {
    const session = deps.session();
    if (!session || running.told) return;
    try {
      const route = `/api/v1/library/transfers/${running.id}/cancel/`;
      const answer = await askTransfer(session, route, 'POST');
      if (answer.status === 204) running.told = true;
    } catch {
      // Asked again at the next round: a Cancel is not lost
    }
  }

  /** Runs the request that does the work, telling the page how far it has got while it waits. */
  async function watched<T>(
    running: Running,
    start: { done: number; total: number | null },
    work: () => Promise<T>,
  ): Promise<T> {
    say(running, start.done, start.total);
    let over = false;
    let timer: ReturnType<typeof setTimeout>;
    const round = async () => {
      const session = deps.session();
      if (session) {
        if (running.cancel) await tellCancel(running);
        try {
          const route = `/api/v1/library/transfers/${running.id}/`;
          const answer = await askTransfer(session, route, 'GET');
          const { done, total } = (answer.body ?? {}) as { done?: unknown; total?: unknown };
          if (!over && answer.status === 200 && isCount(done) && (total === null || isCount(total)))
            say(running, done, total);
        } catch {
          // The next round asks again
        }
      }
      if (!over) timer = setTimeout(() => void round(), deps.progressMs ?? PROGRESS_MS);
    };
    timer = setTimeout(() => void round(), deps.progressMs ?? PROGRESS_MS);
    try {
      return await work();
    } finally {
      over = true;
      clearTimeout(timer);
    }
  }

  /**
   * The picked files, all in one request: it is checked against the session once, at the start, so a lock while it
   * runs stops nothing, as for the other three.
   */
  async function importImagesOnce(options: unknown, running: Running): Promise<BridgeResult> {
    const parsed = parseImportImages(options);
    if (!parsed) return error('invalid_arguments');
    const picked = await deps.dialogs.pickImages();
    if (!picked || picked.length === 0) return { kind: 'cancelled' };
    if (!picked.every(isDialogPath)) return error('invalid_arguments');
    if (picked.length > MAX_IMPORT_FILES) return error('too_many_files');
    if (running.cancel) return { ...nothingImported, stopped: 'cancelled' };
    return sendFiles(parsed, picked, running);
  }

  async function sendFiles(
    parsed: ImportImagesOptions,
    picked: string[],
    running: Running,
  ): Promise<BridgeResult> {
    running.operation = 'import-images';
    const request: Record<string, unknown> = { paths: picked, transfer: { id: running.id } };
    if (parsed.folderId) request.folder_id = parsed.folderId;
    const limit = { ...UNTIMED, maxResponse: MAX_IMPORT_RESPONSE };
    const answer = await watched(running, { done: 0, total: picked.length }, () =>
      send(parsed, '/api/v1/images/import/', request, limit),
    );
    if (isResult(answer)) return answer;
    const body = (answer.body ?? {}) as Record<string, unknown>;
    if (answer.status !== 200 || !Array.isArray(body.results)) {
      return error(codeOf(body), answer.status);
    }
    let imported = 0;
    let duplicates = 0;
    let present = 0;
    const refused: RefusedFile[] = [];
    for (const row of body.results as {
      index?: unknown;
      status?: unknown;
      duplicate?: unknown;
      code?: unknown;
    }[]) {
      if (row?.status === 'ok') {
        if (row.duplicate === true) duplicates += 1;
        else imported += 1;
      } else if (row?.status === 'present') {
        present += 1;
      } else if (row?.status === 'refused') {
        const file = typeof row.index === 'number' ? picked[row.index] : undefined;
        refused.push(refusedFile(file, row.code));
      }
    }
    return {
      kind: 'imported',
      imported,
      duplicates,
      refused,
      ...(present > 0 ? { alreadyPresent: present } : {}),
      ...stoppedBy(body),
    };
  }

  /** A whole folder: the sidecar walks and imports it, and answers counts and the names of the first files refused. */
  async function importFolderOnce(options: unknown, running: Running): Promise<BridgeResult> {
    const parsed = parseImportImages(options);
    if (!parsed) return error('invalid_arguments');
    const folder = await deps.dialogs.pickFolder();
    if (!folder) return { kind: 'cancelled' };
    if (!isDialogPath(folder)) return error('invalid_arguments');
    if (running.cancel) return { ...nothingImported, stopped: 'cancelled' };
    return sendFolder(parsed, folder, running);
  }

  async function sendFolder(
    parsed: ImportImagesOptions,
    folder: string,
    running: Running,
  ): Promise<BridgeResult> {
    running.operation = 'import-folder';
    const request: Record<string, unknown> = { path: folder, transfer: { id: running.id } };
    if (parsed.folderId) request.folder_id = parsed.folderId;
    const answer = await watched(running, { done: 0, total: null }, () =>
      send(parsed, '/api/v1/images/import-folder/', request, UNTIMED),
    );
    if (isResult(answer)) return answer;
    const body = (answer.body ?? {}) as Record<string, unknown>;
    if (answer.status !== 200 || !Array.isArray(body.refused)) {
      return error(codeOf(body), answer.status);
    }
    const refused = (body.refused as { name?: unknown; code?: unknown }[])
      .slice(0, MAX_NAMED)
      .map((row) => refusedFile(typeof row?.name === 'string' ? row.name : undefined, row?.code));
    const more = whole(body.refused_total) - refused.length;
    const present = whole(body.already_present);
    return {
      kind: 'imported',
      imported: whole(body.imported),
      duplicates: whole(body.duplicates),
      refused,
      ...(present > 0 ? { alreadyPresent: present } : {}),
      ...(more > 0 ? { refusedMore: more } : {}),
      skipped: counts(body.skipped),
      ...stoppedBy(body),
    };
  }

  /**
   * What the person dropped on the window: the preload read the paths from the drop itself and the page never had them.
   * A taken-over renderer process could still send paths of its own, so folders and network paths are shown and
   * confirmed first. Files go in one request, each folder in one of its own.
   */
  async function importDroppedOnce(
    options: unknown,
    running: Running,
    dropped: unknown,
  ): Promise<BridgeResult> {
    const parsed = parseImportImages(options);
    if (!parsed) return error('invalid_arguments');
    if (!Array.isArray(dropped) || dropped.length === 0) return error('nothing_dropped');
    if (dropped.length > MAX_IMPORT_FILES) return error('too_many_files');
    // An empty one is something dropped that has no file on this computer (a picture straight from a web page)
    const paths = dropped.filter((item) => item !== '');
    const pathless = dropped.length - paths.length;
    if (paths.length === 0) return error('nothing_dropped');
    if (!paths.every((item) => isDroppedPath(item, deps.platform))) {
      return error('invalid_arguments');
    }
    // Before anything looks at them: a look at a network path already talks to its server. What is confirmed is
    // shown whole: every location here, every folder below, never "and more".
    const shares = [...new Set(paths.filter(isNetworkPath).map(shareRoot))];
    if (shares.length > MAX_DROPPED_FOLDERS) return error('too_many_locations');
    if (shares.length > 0 && !(await deps.dialogs.confirmDrop('network', shares.map(shownPath)))) {
      return { kind: 'cancelled' };
    }
    const files: string[] = [];
    const folders: string[] = [];
    const isFolder = deps.isFolder ?? isDirectory;
    for (const item of paths) ((await isFolder(item)) ? folders : files).push(item);
    if (folders.length > MAX_DROPPED_FOLDERS) return error('too_many_folders');
    if (
      folders.length > 0 &&
      !(await deps.dialogs.confirmDrop('folders', folders.map(shownPath)))
    ) {
      return { kind: 'cancelled' };
    }

    const parts: { folder?: string; send: () => Promise<BridgeResult> }[] = [
      ...(files.length > 0 ? [{ send: () => sendFiles(parsed, files, running) }] : []),
      ...folders.map((folder) => ({ folder, send: () => sendFolder(parsed, folder, running) })),
    ];
    let done: Imported = pathless
      ? { ...nothingImported, skipped: { not_on_disk: pathless } }
      : nothingImported;
    for (const [index, part] of parts.entries()) {
      if (running.cancel) return { ...done, stopped: 'cancelled' };
      // Each request is a transfer of its own to the engine
      if (index > 0) Object.assign(running, { id: randomUUID(), told: false });
      const result = await part.send();
      if (result.kind === 'imported') {
        done = together(done, result);
      } else if (result.kind !== 'error') {
        return result;
      } else if (part.folder && parts.length > 1 && FOLDER_REFUSALS.has(result.code)) {
        // That folder's own trouble: the others still go
        const refused = [refusedFile(part.folder, result.code)];
        done = together(done, { ...nothingImported, refused });
      } else {
        // Nothing is in yet when the first part fails; later, what is in stays counted
        return index === 0 ? result : { ...done, error: { code: result.code } };
      }
      if (done.stopped || done.error) break;
    }
    return done;
  }

  async function exportLibraryOnce(options: unknown, running: Running): Promise<BridgeResult> {
    const context = parseContext(options);
    if (!context) return error('invalid_arguments');
    let target = await deps.dialogs.pickExportTarget();
    if (!target) return { kind: 'cancelled' };
    if (!isDialogPath(target)) return error('invalid_arguments');
    if (!target.toLowerCase().endsWith('.imageprep')) target += '.imageprep';
    if (running.cancel) return { kind: 'export-cancelled' };
    const request = { path: target, transfer: { id: running.id } };
    const answer = await watched(running, { done: 0, total: null }, () =>
      send(context, '/api/v1/library/export/', request, UNTIMED),
    );
    if (isResult(answer)) return answer;
    const body = (answer.body ?? {}) as Record<string, unknown>;
    if (answer.status !== 200) {
      return codeOf(body) === 'cancelled'
        ? { kind: 'export-cancelled' }
        : error(codeOf(body), answer.status);
    }
    return {
      kind: 'exported',
      counts: counts(body.counts),
      bytes: whole(body.bytes),
      missingFiles: whole(body.missing_files),
    };
  }

  async function importLibraryOnce(options: unknown, running: Running): Promise<BridgeResult> {
    const context = parseContext(options);
    if (!context) return error('invalid_arguments');
    const file = await deps.dialogs.pickLibraryFile();
    if (!file) return { kind: 'cancelled' };
    if (!isDialogPath(file)) return error('invalid_arguments');
    return sendLibrary(context, file, running);
  }

  /**
   * The library file the system gave the app. The person is asked in here, and what they said is used at once and kept
   * nowhere: a page can bring the question up, for a file that waits, and nothing more. The page hears of an import alone.
   */
  async function importOpenedOnce(options: unknown, running: Running): Promise<BridgeResult> {
    const context = parseContext(options);
    if (!context) return error('invalid_arguments');
    const given = deps.opened?.take();
    if (!given) return { kind: 'cancelled' };
    const { file, others } = given;
    const name = shownPath(path.basename(file));
    let how: Asked = 'left';
    const refuse = async (why: NotOpened): Promise<BridgeResult> => {
      await deps.dialogs.openFailed(name, why);
      return { kind: 'cancelled' };
    };
    try {
      // First, for a look at a network path already talks to its server
      if (
        isNetworkPath(file) &&
        !(await deps.dialogs.confirmDrop('network', [shownPath(shareRoot(file))]))
      )
        return { kind: 'cancelled' };
      const seen = await look(file);
      if (typeof seen === 'string') return await refuse(seen);
      const folder = shownPath(path.dirname(file));
      const { profile } = deps;
      const asked = { name, folder, bytes: seen.bytes, others, ...(profile ? { profile } : {}) };
      if (!(await deps.dialogs.confirmLibrary(asked))) return { kind: 'cancelled' };
      // The file they were asked about, and no other put in its place meanwhile
      const now = await look(file);
      if (typeof now === 'string') return await refuse(now);
      if (now.same !== seen.same) return await refuse('changed');
      how = 'imported';
    } finally {
      deps.opened?.asked(how);
    }
    return sendLibrary(context, file, running);
  }

  async function sendLibrary(
    context: CallContext,
    file: string,
    running: Running,
  ): Promise<BridgeResult> {
    running.operation = 'import-library';
    if (running.cancel) {
      return {
        kind: 'library-imported',
        counts: {},
        duplicates: 0,
        skipped: {},
        stopped: 'cancelled',
      };
    }
    const request = { path: file, transfer: { id: running.id } };
    const answer = await watched(running, { done: 0, total: null }, () =>
      send(context, '/api/v1/library/import/', request, UNTIMED),
    );
    if (isResult(answer)) return answer;
    const body = (answer.body ?? {}) as Record<string, unknown>;
    if (answer.status !== 200) return error(codeOf(body), answer.status);
    return {
      kind: 'library-imported',
      counts: counts(body.counts),
      duplicates: whole(body.duplicates),
      skipped: counts(body.skipped),
      ...(cancelled(body) ? { stopped: 'cancelled' as const } : {}),
    };
  }

  /** The app's own folder, and the profile's wherever that is (a checkout's is apart). */
  const insideOwn = async (target: string): Promise<boolean> =>
    (await insideFolder(target, deps.appFolder)) || insideFolder(target, deps.dataDir);

  // One save dialog at a time; the streams then run side by side.
  let asking = false;
  const streaming = new Map<AbortController, Promise<unknown>>();

  /** A download reads, so one an engine's end cut off before it began is asked of the next. A code when there is none. */
  async function openAgain(
    parsed: CallContext & { route: string },
    signal: AbortSignal,
  ): Promise<DownloadSource | 'engine_stopped' | 'engine_restarted'> {
    for (let tries = 0; tries < 3 && !signal.aborted; tries += 1) {
      const session = deps.session() ?? (await deps.ready());
      if (!session) return 'engine_stopped';
      try {
        return await (deps.open ?? openDownload)(session, parsed, parsed.route, signal);
      } catch (failure) {
        // One that took its time is not asked to take it again
        if ((failure as Error).message === 'timeout') break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    return 'engine_restarted';
  }

  async function downloadOnce(options: unknown): Promise<BridgeResult> {
    const parsed = parseDownload(options, deps.module?.downloads);
    if (!parsed) return error('invalid_arguments');
    if (restoring || asking || streaming.size >= MAX_DOWNLOADS) return error('busy');
    const abort = new AbortController();
    asking = true;
    let asked = true;
    const answered = () => {
      if (asked) asking = false;
      asked = false;
    };
    try {
      // The answer first (a refusal opens no dialog, and it carries the name); its body waits, unread.
      const source = await openAgain(parsed, abort.signal);
      if (typeof source === 'string') return told(error(source));
      if (source.status !== 200) {
        return told(error(codeOf(await source.errorBody()), source.status));
      }
      let target: string | null = null;
      try {
        target = await deps.dialogs.pickSaveTarget(
          suggestedName(source.headers, parsed.kind, parsed.name),
        );
      } finally {
        if (!target) source.discard();
      }
      if (!target) return { kind: 'cancelled' };
      if (!isDialogPath(target) || (await insideOwn(target))) {
        source.discard();
        return told(error(isDialogPath(target) ? 'inside_library' : 'invalid_arguments'));
      }
      const writing = source.saveTo(target);
      streaming.set(
        abort,
        writing.catch(() => undefined),
      );
      // Only now: until the stream counts as work, the dialog that was asked does
      answered();
      try {
        return { kind: 'saved', bytes: await writing };
      } catch (failure) {
        return told(error(writeFailure(failure)));
      }
    } finally {
      answered();
      streaming.delete(abort);
    }
  }

  /** Stops every download and waits for its partial file to go. */
  async function abortDownloads(): Promise<void> {
    const running = [...streaming];
    for (const [abort] of running) abort.abort();
    await Promise.all(running.map(([, done]) => done));
  }

  async function restoreOnce(options: unknown): Promise<BridgeResult> {
    const context = parseContext(options);
    if (!context) return error('invalid_arguments');
    const file = await deps.dialogs.pickBackup(path.join(deps.dataDir, 'backups'));
    if (!file) return { kind: 'cancelled' };
    if (!isDialogPath(file)) return error('invalid_arguments');
    if (!(await deps.dialogs.confirmRestore(safeName(file)))) return { kind: 'cancelled' };
    const answer = await send(context, '/api/v1/library/restore/', { path: file });
    const restart = async (restored: boolean) => {
      try {
        await deps.dialogs.restoreDone(restored);
      } finally {
        deps.restart();
      }
    };
    // The engine may have closed its database and not answered: only a 4xx says nothing was stopped.
    if (isResult(answer)) {
      if (answer.kind === 'error' && answer.code === 'engine_stopped') return answer;
      await restart(false);
      return error('restore_failed');
    }
    if (answer.status === 200) {
      await restart(true);
      return { kind: 'restored' };
    }
    if (answer.status >= 400 && answer.status < 500) {
      return error(codeOf(answer.body), answer.status);
    }
    await restart(false);
    return error('restore_failed', answer.status);
  }

  // One of the four imports and exports at a time, and none beside a restore, which replaces the database under them.
  let transfer: Running | null = null;
  let restoring = false;

  /** A second one is `busy`, with no dialog, so a page script can't stack native dialogs. The sender is checked first. */
  function exclusive(
    operation: TransferOperation | null,
    run: (options: unknown, running: Running, extra: unknown) => Promise<BridgeResult>,
  ) {
    return async (
      event: IpcEventLike,
      options: unknown,
      extra?: unknown,
    ): Promise<BridgeResult> => {
      if (!fromApp(event)) return error('refused');
      if (transfer || restoring) return error('busy');
      const running: Running = { id: randomUUID(), operation, cancel: false, told: false };
      transfer = running;
      try {
        running.ended = run(options, running, extra).then(told);
        return await running.ended;
      } finally {
        transfer = null;
        deps.opened?.free();
        if (running.said !== undefined) deps.progress?.(null);
      }
    };
  }

  /** A library file that comes while something else runs is said to have come at a bad time, and is not kept for later. */
  function refuseOpened(): boolean {
    if (!transfer && !restoring && !asking) return false;
    const given = deps.opened?.take();
    if (!given) return true;
    void deps.dialogs
      .openFailed(shownPath(path.basename(given.file)), 'busy')
      .finally(() => deps.opened?.asked('busy'));
    return true;
  }

  const importWaiting = exclusive('import-library', importOpenedOnce);
  /** The page asks this as it is unlocked, and when main says that a file came; mostly there is none, and nothing happens. */
  async function importOpened(event: IpcEventLike, options: unknown): Promise<BridgeResult> {
    if (!fromApp(event)) return error('refused');
    if (!deps.opened?.waits() || refuseOpened()) return { kind: 'cancelled' };
    return importWaiting(event, options);
  }

  // The one whose page went before it heard the end
  let orphan: Running | null = null;

  /** The page that made the running call is gone (it crashed, or another load took its place). */
  function pageGone(): void {
    if (transfer && transfer.operation !== null) orphan = transfer;
  }

  /**
   * A new page asks, once, for what the last one was waiting for: it is told how far that is, and then how it ended.
   * Null when there is nothing, or nothing to say.
   */
  async function resumeTransfer(event: IpcEventLike): Promise<Resumed | null> {
    if (!fromApp(event) || !orphan?.ended) return null;
    const held = orphan;
    orphan = null;
    if (transfer === held && held.at) {
      held.said = undefined;
      say(held, held.at.done, held.at.total);
    }
    const result = await held.ended!.catch(() => null);
    if (!result || result.kind === 'cancelled' || held.operation === null) return null;
    return { operation: held.operation, result };
  }

  /**
   * Stops the import or export that is running. The page names nothing and sends nothing: main knows which it is, and
   * needs no session to tell the engine, so it works behind the lock screen. False when there is none.
   */
  async function cancelTransfer(event: IpcEventLike): Promise<boolean> {
    if (!fromApp(event) || !transfer || transfer.operation === null) return false;
    transfer.cancel = true;
    await tellCancel(transfer);
    return true;
  }

  /** A module's calls: each runs alone and only for the app's page, like the app's own. What it answers is its own. */
  const tools: CallTools = {
    pickFile: (ask) => deps.dialogs.pickFile(ask),
    confirmNetwork: (location) => deps.dialogs.confirmDrop('network', [shownPath(location)]),
    send,
  };
  const added = Object.fromEntries(
    Object.entries(deps.module?.calls ?? {}).map(([name, { dropped: drops, run }]) => [
      name,
      exclusive(
        null,
        (options, _running, dropped) =>
          run(tools, options, drops ? (dropped ?? []) : undefined) as Promise<BridgeResult>,
      ),
    ]),
  );

  async function restoreBackup(event: IpcEventLike, options: unknown): Promise<BridgeResult> {
    if (!fromApp(event)) return error('refused');
    // a restart would cut a download that is still streaming
    if (restoring || transfer || asking || streaming.size > 0) return error('busy');
    restoring = true;
    try {
      return told(await restoreOnce(options));
    } finally {
      restoring = false;
    }
  }

  return {
    importImages: exclusive('import-images', importImagesOnce),
    importFolder: exclusive('import-folder', importFolderOnce),
    importDropped: exclusive('import-images', importDroppedOnce),
    added,
    exportLibrary: exclusive('export-library', exportLibraryOnce),
    importLibrary: exclusive('import-library', importLibraryOnce),
    importOpened,
    refuseOpened,
    cancelTransfer,
    resumeTransfer,
    pageGone,
    download: async (event: IpcEventLike, options: unknown): Promise<BridgeResult> =>
      fromApp(event) ? downloadOnce(options) : error('refused'),
    restoreBackup,
    abortDownloads,
    /** Whether an import, export, download or restore is under way. */
    working: (): boolean => transfer !== null || restoring || asking || streaming.size > 0,
  };
}
