// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The profiles of this install: the first library (`<userData>/data`, always there, never deleted from here) and any
 * others, each a folder of its own in `<userData>/profiles` with its database, library, backups and secrets. They keep
 * people's libraries apart; they are no security boundary (one OS user, one keychain). `<userData>/shared` belongs to
 * none of them: a folder that all profiles of this install share. No profile's name has its shape, and deleting one never
 * looks there.
 *
 * `<userData>/profiles.json` holds the names. **It is never trusted:** a regular file, small, folder names of the shape
 * `create` makes and no other. A damaged one is left as it is and changes nothing: only the first library opens then.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { withoutHidden } from './bridge/validate';
import { writeAtomically } from './sidecar/secrets';
import { openablePath } from './opened';

export const PROFILES_FILE = 'profiles.json';
export const PROFILES_FOLDER = 'profiles';
/** Not a name Chromium uses beside it (`Shared Dictionary`, `SharedStorage`). */
export const SHARED_FOLDER = 'shared';
/** The first library's name in the list and in links; never a folder in `profiles`. */
export const MAIN = 'main';
export const MAX_PROFILES = 50;
export const MAX_NAME = 40;
const MAX_FILE = 64 * 1024;
const FOLDER = /^p-[0-9a-f]{16}$/;
const DELETING = /^\.deleting-[0-9a-f]{16}$/;

export interface Profile {
  /** `MAIN`, or the folder's name. */
  id: string;
  name: string;
  /** Its folder is gone, or is a link: it can't be opened, and is never made again (that would make new secrets). */
  missing: boolean;
}

export interface ProfileList {
  profiles: Profile[];
  /** The file is there and can't be read: nothing may be added, renamed or deleted. */
  damaged: boolean;
}

export type ProfileProblem =
  | 'name_empty'
  | 'name_taken'
  | 'too_many'
  | 'damaged'
  | 'unknown'
  | 'in_use'
  | 'failed'
  | 'half_deleted';

interface Stored {
  main: string;
  profiles: { folder: string; name: string }[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A name as it is kept and shown: one line, no hidden or direction characters, at most `MAX_NAME` characters. */
export function cleanName(text: string): string {
  // Half a character (a lone surrogate) would fail the page it is put in
  const line = withoutHidden(
    text
      .replace(/\p{Cs}/gu, '')
      .normalize('NFC')
      .replace(/\s+/g, ' '),
  ).trim();
  return [...line].slice(0, MAX_NAME).join('').trim();
}

function parse(text: string): Stored | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.main !== 'string' || !Array.isArray(value.profiles)) {
    return null;
  }
  if (value.profiles.length >= MAX_PROFILES) return null;
  const main = cleanName(value.main);
  const seen = new Set<string>();
  const profiles: Stored['profiles'] = [];
  for (const entry of value.profiles as unknown[]) {
    if (!isRecord(entry) || typeof entry.folder !== 'string' || typeof entry.name !== 'string') {
      return null;
    }
    const name = cleanName(entry.name);
    if (!FOLDER.test(entry.folder) || seen.has(entry.folder) || !name) return null;
    seen.add(entry.folder);
    profiles.push({ folder: entry.folder, name });
  }
  return main ? { main, profiles } : null;
}

/** A real folder: not a link, nor a Windows junction, to one. */
function isFolder(file: string): boolean {
  try {
    return fs.lstatSync(file).isDirectory();
  } catch {
    return false;
  }
}

export class Profiles {
  /** The folder that all profiles of this install share; whoever needs it makes it. */
  readonly installDir: string;
  private readonly file: string;
  private readonly root: string;

  constructor(
    private readonly userData: string,
    private readonly mainDataDir: string,
  ) {
    this.file = path.join(userData, PROFILES_FILE);
    this.root = path.join(userData, PROFILES_FOLDER);
    this.installDir = path.join(userData, SHARED_FOLDER);
  }

  private read(): Stored | 'none' | 'damaged' {
    let info;
    try {
      info = fs.lstatSync(this.file, { throwIfNoEntry: false });
      // Gone, with libraries still there: say so rather than open as if there were only the first
      if (!info) return this.holdsLibraries() ? 'damaged' : 'none';
      if (!info.isFile() || info.size > MAX_FILE) return 'damaged';
      return parse(fs.readFileSync(this.file, 'utf8')) ?? 'damaged';
    } catch {
      return 'damaged';
    }
  }

  private holdsLibraries(): boolean {
    if (!isFolder(this.root)) return false;
    try {
      return fs
        .readdirSync(this.root)
        .some(
          (name) => this.folderOf(name) && fs.readdirSync(path.join(this.root, name)).length > 0,
        );
    } catch {
      return true;
    }
  }

  /** The stored list to change, or null when it can't be read. */
  private editable(): Stored | null {
    const stored = this.read();
    if (stored === 'damaged') return null;
    return stored === 'none' ? { main: 'Main', profiles: [] } : stored;
  }

  private write(stored: Stored): void {
    fs.mkdirSync(this.userData, { recursive: true });
    writeAtomically(this.file, Buffer.from(`${JSON.stringify(stored, null, 2)}\n`));
  }

  list(): ProfileList {
    const stored = this.read();
    const known = typeof stored === 'string' ? { main: 'Main', profiles: [] } : stored;
    return {
      damaged: stored === 'damaged',
      profiles: [
        { id: MAIN, name: known.main, missing: false },
        ...known.profiles.map(({ folder, name }) => ({
          id: folder,
          name,
          missing: this.folderOf(folder) === null,
        })),
      ],
    };
  }

  /** The folder of a listed profile, or null: not of our making, a link, or its parent is one. */
  private folderOf(id: string): string | null {
    if (!FOLDER.test(id) || !isFolder(this.root)) return null;
    const folder = path.join(this.root, id);
    return isFolder(folder) ? folder : null;
  }

  /** Where a listed profile's data is, or null when there is no such profile to open. */
  dataDir(id: string): string | null {
    if (id === MAIN) return this.mainDataDir;
    const stored = this.read();
    if (typeof stored === 'string' || !stored.profiles.some((p) => p.folder === id)) return null;
    return this.folderOf(id);
  }

  private refusedName(stored: Stored, name: string, but?: string): ProfileProblem | null {
    if (!name) return 'name_empty';
    const others = [
      { id: MAIN, name: stored.main },
      ...stored.profiles.map((p) => ({ id: p.folder, name: p.name })),
    ];
    const same = name.toLocaleLowerCase();
    return others.some((p) => p.id !== but && p.name.toLocaleLowerCase() === same)
      ? 'name_taken'
      : null;
  }

  /** Makes an empty profile; its secrets and database come with its first start. */
  create(typed: string): { id: string } | { problem: ProfileProblem } {
    const stored = this.editable();
    if (!stored) return { problem: 'damaged' };
    if (stored.profiles.length + 1 >= MAX_PROFILES) return { problem: 'too_many' };
    const name = cleanName(typed);
    const refused = this.refusedName(stored, name);
    if (refused) return { problem: refused };
    const id = `p-${randomBytes(8).toString('hex')}`;
    const folder = path.join(this.root, id);
    try {
      fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
      if (!isFolder(this.root)) return { problem: 'failed' };
      fs.mkdirSync(folder, { mode: 0o700 });
    } catch {
      return { problem: 'failed' };
    }
    try {
      this.write({ ...stored, profiles: [...stored.profiles, { folder: id, name }] });
    } catch {
      // Empty still: nothing listed names it
      fs.rmdirSync(folder);
      return { problem: 'failed' };
    }
    return { id };
  }

  rename(id: string, typed: string): ProfileProblem | null {
    const stored = this.editable();
    if (!stored) return 'damaged';
    const name = cleanName(typed);
    if (id !== MAIN && !stored.profiles.some((p) => p.folder === id)) return 'unknown';
    const refused = this.refusedName(stored, name, id);
    if (refused) return refused;
    try {
      this.write(
        id === MAIN
          ? { ...stored, main: name }
          : {
              ...stored,
              profiles: stored.profiles.map((p) => (p.folder === id ? { ...p, name } : p)),
            },
      );
    } catch {
      return 'failed';
    }
    return null;
  }

  /**
   * Removes a profile for good, its backups too. No engine may run on it. It is renamed first, so that a removal cut
   * short leaves no half library under its name; `finishDeleting` does the rest at the next start. Links in it go, what
   * they point to stays (`fs.rmSync`).
   */
  remove(id: string): ProfileProblem | null {
    const stored = this.editable();
    if (!stored) return 'damaged';
    if (!stored.profiles.some((p) => p.folder === id)) return 'unknown';
    const folder = this.folderOf(id);
    if (folder && engineRunsOn(folder)) return 'in_use';
    const going = path.join(this.root, `.deleting-${randomBytes(8).toString('hex')}`);
    try {
      if (folder) {
        if (fs.realpathSync(folder) !== path.join(fs.realpathSync(this.root), id)) return 'failed';
        fs.renameSync(folder, going);
      }
    } catch {
      return 'failed';
    }
    try {
      this.write({ ...stored, profiles: stored.profiles.filter((p) => p.folder !== id) });
    } catch {
      // Still listed, so it must still be there: under its new name the next start would erase it
      try {
        if (folder) fs.renameSync(going, folder);
      } catch {
        return 'half_deleted';
      }
      return 'failed';
    }
    void this.finishDeleting();
    return null;
  }

  /**
   * Removes what an earlier deletion left. Only folders `remove` renamed, never through a link. A library can be large:
   * nothing waits for this, and the next start goes on with what is left.
   */
  async finishDeleting(): Promise<void> {
    let names: string[] = [];
    try {
      if (isFolder(this.root)) names = fs.readdirSync(this.root);
    } catch {
      // The first library opens all the same
    }
    for (const name of names) {
      const left = path.join(this.root, name);
      if (!DELETING.test(name) || !isFolder(left)) continue;
      // A file held open (Windows) fails it: the next start tries again
      await fs.promises.rm(left, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    }
  }
}

/**
 * Whether an engine holds the folder: the same question a second engine asks (`engine/packages/sidecar/src/lock.ts`),
 * SQLite's exclusive lock on `library.lock`, which the operating system lets go of with the process.
 */
function engineRunsOn(folder: string): boolean {
  const file = path.join(folder, 'library.lock');
  if (!fs.existsSync(file)) return false;
  let handle: DatabaseSync | undefined;
  try {
    handle = new DatabaseSync(file, { timeout: 0 });
    handle.exec('begin exclusive');
    return false;
  } catch {
    // Held, or not to be asked: either way the folder is left alone
    return true;
  } finally {
    handle?.close();
  }
}

/** The two arguments a relaunch carries; what they name is checked against the list like any other choice. */
export const CHOOSE_PROFILE = '--choose-profile';
const PROFILE = '--profile=';

/** How the relaunched app starts: in the picker, or in the profile it left. */
export function relaunchArgs(
  argv: readonly string[],
  to: 'choose' | { profile: string },
): string[] {
  // Nor a library the app was opened with: it was asked about, or left
  const kept = argv
    .slice(1)
    .filter(
      (arg) => arg !== CHOOSE_PROFILE && !arg.startsWith(PROFILE) && openablePath(arg) === null,
    );
  return [...kept, to === 'choose' ? CHOOSE_PROFILE : `${PROFILE}${to.profile}`];
}

/**
 * The profile to open without asking, or null to show the picker: the one a relaunch names, else the only one there is.
 */
export function profileToOpen(argv: readonly string[], profiles: Profiles): string | null {
  if (argv.includes(CHOOSE_PROFILE)) return null;
  const named = argv.find((arg) => arg.startsWith(PROFILE))?.slice(PROFILE.length);
  if (named !== undefined) return profiles.dataDir(named) ? named : null;
  const { profiles: all, damaged } = profiles.list();
  return all.length === 1 && !damaged ? MAIN : null;
}
