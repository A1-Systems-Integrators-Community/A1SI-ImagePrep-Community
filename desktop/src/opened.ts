// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * An exported library (`.imageprep`) opened from the system: a double click, "Open with", a drop on the Dock icon. It is a
 * way in for files from anywhere, so this holds one name and nothing else happens to it here: nothing is read, and the
 * person is asked, inside one call of the page's (`importOpened`, `bridge/handlers.ts`), once the library is open and
 * unlocked.
 */
import { lstat } from 'node:fs/promises';
import path from 'node:path';

export const LIBRARY_EXTENSION = '.imageprep';
/** An empty ZIP archive, which a library is one of, has this many bytes. */
const MIN_BYTES = 22;
/** A file on a disk or a server that is away. */
const LOOK_MS = 5000;

/** Whether the text is one an OS gives for a file: whole characters, and none that moves or hides the rest. */
function isPlainText(value: string): boolean {
  if (/\p{Surrogate}/u.test(value)) return false;
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code < 0x20 || (code >= 0x7f && code < 0xa0) || code === 0x2028 || code === 0x2029)
      return false;
  }
  return true;
}

/** Windows: `C:\…` or `\\server\share\…`, no device path, and no second colon (a file's hidden streams). */
function isWindowsPath(value: string): boolean {
  if (/^[A-Za-z]:\\/.test(value)) return !value.slice(2).includes(':');
  return /^\\\\[^\\/?.][^\\/]*\\[^\\/]+\\/.test(value) && !value.includes(':');
}

/** The one shape of name taken: absolute, as the system writes it, ending in `.imageprep`. The disk is not asked. */
export function openablePath(
  value: unknown,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return null;
  if (!isPlainText(value)) return null;
  const on = platform === 'win32' ? path.win32 : path.posix;
  const rooted =
    platform === 'win32' ? isWindowsPath(value) : value.startsWith('/') && value[1] !== '/';
  if (!rooted || on.normalize(value) !== value) return null;
  const name = on.basename(value);
  const isLibrary =
    name.length > LIBRARY_EXTENSION.length && name.toLowerCase().endsWith(LIBRARY_EXTENSION);
  return isLibrary ? value : null;
}

/**
 * The file a start was given (Windows and Linux; macOS says it with `open-file`). Its place in the line doesn't matter,
 * what begins with `-` is a switch, and nothing here is relative to a folder.
 */
export function openedFromArgs(
  argv: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (platform === 'darwin') return null;
  for (const arg of argv.slice(1)) {
    const file = arg.startsWith('-') ? null : openablePath(arg, platform);
    if (file) return file;
  }
  return null;
}

/** What a look at the file tells, without opening it: enough to know it again. */
export interface Seen {
  bytes: number;
  same: string;
}

export type NotOpened = 'missing' | 'not_a_file' | 'no_answer' | 'changed';

/** Looks a disk has not answered yet: each holds one of Node's few file threads, which serve the page too. */
const unanswered = new Set<string>();
const MOST_UNANSWERED = 2;

/** A look, never a read: an ordinary file, not a link, that could be a library. */
export async function look(
  file: string,
  ms = LOOK_MS,
  ask: typeof lstat = lstat,
): Promise<Seen | NotOpened> {
  if (unanswered.has(file) || unanswered.size >= MOST_UNANSWERED) return 'no_answer';
  unanswered.add(file);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<NotOpened>((resolve) => {
    timer = setTimeout(() => resolve('no_answer'), ms);
  });
  const found = ask(file)
    .then(
      (stats): Seen | NotOpened =>
        stats.isFile() && stats.size >= MIN_BYTES
          ? { bytes: stats.size, same: [stats.dev, stats.ino, stats.size, stats.mtimeMs].join('/') }
          : 'not_a_file',
      (): NotOpened => 'missing',
    )
    .finally(() => unanswered.delete(file));
  return Promise.race([found, late]).finally(() => clearTimeout(timer));
}

/** A file nobody got to in this time was opened for something else by now. */
const KEPT_MS = 10 * 60_000;
/** After a Cancel, or a word that a file can't be opened: any program can have the app ask, so it doesn't ask for ever. */
const QUIET_MS = 2_000;
const MANY = 3;
const MANY_MS = 10 * 60_000;

/** How a question ended: with an import, or not; `busy` is a file refused because something else was running. */
export type Asked = 'imported' | 'left' | 'busy';

export interface OpenedDeps {
  /** A file waits: the page is told, if it can take it now. It asks by itself once it is unlocked. */
  offer(): void;
  log(line: string): void;
  platform?: NodeJS.Platform;
  now?: () => number;
}

/** The one file that waits to be asked about. */
export function openedFiles(deps: OpenedDeps) {
  const now = deps.now ?? (() => performance.now());
  let waiting: { file: string; at: number } | null = null;
  let others = 0;
  /** The file that is asked about, and the last that came meanwhile. */
  let asking: string | null = null;
  let next: string | null = null;
  let told: { at: number; busy: boolean }[] = [];

  const drop = () => {
    waiting = null;
    others = 0;
  };
  const fresh = () => {
    if (waiting && now() - waiting.at > KEPT_MS) drop();
    return waiting;
  };
  const quiet = (): boolean => {
    const last = told.at(-1);
    if (!last) return false;
    const many = told.filter(({ at }) => last.at - at < MANY_MS).length >= MANY;
    return now() - last.at < (many ? MANY_MS : QUIET_MS);
  };
  const wait = (file: string) => {
    const before = fresh();
    if (before && before.file !== file) others += 1;
    waiting = { file, at: now() };
    deps.log('[shell] a library file waits to be opened');
    deps.offer();
  };
  return {
    /** From the system or a second start: anything at all, so its shape is checked here. The newest takes the place. */
    arrive(value: unknown): void {
      const file = openablePath(value, deps.platform);
      if (!file) return deps.log('[shell] a file to open was refused by its name');
      if (asking !== null) {
        if (file !== asking) next = file;
        return;
      }
      if (quiet()) return deps.log('[shell] a file to open came too soon after the last one');
      wait(file);
    },
    waits: (): boolean => fresh() !== null,
    /** The file, once: from here on it is asked about, and none other is. `others` came with it and were left. */
    take(): { file: string; others: number } | null {
      const found = fresh();
      if (!found) return null;
      const taken = { file: found.file, others };
      drop();
      asking = found.file;
      return taken;
    },
    /**
     * The question is over. Whatever ended without an import counts towards the quiet. One that came during a question
     * that ended with an import is offered now: it is told that something else runs, rather than lost without a word.
     */
    asked(how: Asked): void {
      const came = next;
      asking = next = null;
      if (how !== 'imported') told = [...told.slice(-9), { at: now(), busy: how === 'busy' }];
      else if (came) wait(came);
    },
    /** What ran has ended: a file refused for it was to be opened again, so that is no reason for quiet any more. */
    free(): void {
      told = told.filter(({ busy }) => !busy);
    },
    /** The app closes, or opens another profile; a question that was open goes with its window. */
    forget(): void {
      drop();
      asking = next = null;
    },
  };
}

export type OpenedFiles = ReturnType<typeof openedFiles>;
