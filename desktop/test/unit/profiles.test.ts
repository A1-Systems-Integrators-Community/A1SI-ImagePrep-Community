// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** The profiles on disk: what is made, listed, opened and deleted, and that nothing read there is trusted. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanName,
  MAIN,
  profileToOpen,
  Profiles,
  relaunchArgs,
  type ProfileList,
} from '../../src/profiles';

let userData: string;
let profiles: Profiles;
const file = () => path.join(userData, 'profiles.json');
const root = () => path.join(userData, 'profiles');
const names = (list: ProfileList) => list.profiles.map((profile) => profile.name);

beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'imageprep-profiles-'));
  profiles = new Profiles(userData, path.join(userData, 'data'));
});
afterEach(() => fs.rmSync(userData, { recursive: true, force: true }));

/** Makes one, with something in its library. */
function make(name: string): string {
  const made = profiles.create(name);
  if (!('id' in made)) throw new Error(made.problem);
  fs.writeFileSync(path.join(root(), made.id, 'imageprep.sqlite3'), 'theirs');
  return made.id;
}
const store = (value: unknown) =>
  fs.writeFileSync(file(), typeof value === 'string' ? value : JSON.stringify(value));

describe('the list', () => {
  it('is the first library alone on a new install, and writes nothing', () => {
    expect(profiles.list()).toEqual({
      damaged: false,
      profiles: [{ id: MAIN, name: 'Main', missing: false }],
    });
    expect(fs.readdirSync(userData)).toEqual([]);
    expect(profiles.dataDir(MAIN)).toBe(path.join(userData, 'data'));
  });

  it('adds a profile in a private folder of its own', () => {
    const id = make('  Anna\n Ruiz ');
    expect(id).toMatch(/^p-[0-9a-f]{16}$/);
    expect(names(profiles.list())).toEqual(['Main', 'Anna Ruiz']);
    expect(profiles.dataDir(id)).toBe(path.join(root(), id));
    if (process.platform !== 'win32') {
      expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.join(root(), id)).mode & 0o777).toBe(0o700);
    }
  });

  it('renames any of them, the first one too', () => {
    const id = make('Anna');
    expect(profiles.rename(id, 'Anne')).toBeNull();
    expect(profiles.rename(MAIN, 'Home')).toBeNull();
    expect(profiles.rename(id, 'ANNE')).toBeNull();
    expect(names(profiles.list())).toEqual(['Home', 'ANNE']);
  });

  it('refuses an empty name, one that is taken, and one past the most it keeps', () => {
    const id = make('Anna');
    expect(profiles.create(' \u200b ')).toEqual({ problem: 'name_empty' });
    expect(profiles.create('anna')).toEqual({ problem: 'name_taken' });
    expect(profiles.create('main')).toEqual({ problem: 'name_taken' });
    expect(profiles.rename(id, 'Main')).toBe('name_taken');
    expect(profiles.rename('p-0000000000000000', 'x')).toBe('unknown');
    for (let i = 0; i < 48; i += 1) make(`n${i}`);
    expect(profiles.list().profiles).toHaveLength(50);
    expect(profiles.create('one more')).toEqual({ problem: 'too_many' });
    expect(profiles.list().damaged).toBe(false);
  });

  it('keeps names to one short line with nothing hidden in it', () => {
    expect(cleanName('a\u202eb\u0000c\td')).toBe('abc d');
    expect([...cleanName('😀'.repeat(60))]).toHaveLength(40);
    // half a character, which no URL can hold
    expect(cleanName('A\ud800b')).toBe('Ab');
    expect(cleanName('a\u061cb')).toBe('ab');
  });
});

describe('a profiles.json that is not ours', () => {
  const folder = 'p-0123456789abcdef';
  it.each([
    ['not JSON', '{'],
    ['a list', []],
    ['no first name', { profiles: [] }],
    ['a traversal', { main: 'M', profiles: [{ folder: '../../Documents', name: 'x' }] }],
    ['an absolute path', { main: 'M', profiles: [{ folder: '/etc', name: 'x' }] }],
    ['the wrong shape of folder', { main: 'M', profiles: [{ folder: `${folder}/x`, name: 'x' }] }],
    [
      'a folder twice',
      {
        main: 'M',
        profiles: [
          { folder, name: 'x' },
          { folder, name: 'y' },
        ],
      },
    ],
    ['a nameless one', { main: 'M', profiles: [{ folder, name: '\u200b' }] }],
    [
      'too many',
      { main: 'M', profiles: Array.from({ length: 50 }, () => ({ folder, name: 'x' })) },
    ],
    ['too large', `{"main":"M","profiles":[]${' '.repeat(64 * 1024)}}`],
  ])('%s: only the first library opens, and nothing changes', (_what, value) => {
    const id = make('Anna');
    store(value);
    const before = fs.readFileSync(file());
    expect(profiles.list()).toEqual({
      damaged: true,
      profiles: [{ id: MAIN, name: 'Main', missing: false }],
    });
    expect(profiles.dataDir(id)).toBeNull();
    expect(profiles.create('New')).toEqual({ problem: 'damaged' });
    expect(profiles.rename(MAIN, 'New')).toBe('damaged');
    expect(profiles.remove(id)).toBe('damaged');
    expect(fs.readFileSync(file())).toEqual(before);
    expect(fs.existsSync(path.join(root(), id, 'imageprep.sqlite3'))).toBe(true);
  });

  it('is damaged as a link, and as a file that is gone from beside its libraries', () => {
    const id = make('Anna');
    const elsewhere = path.join(userData, 'elsewhere.json');
    fs.renameSync(file(), elsewhere);
    expect(profiles.list().damaged).toBe(true);
    fs.symlinkSync(elsewhere, file());
    expect(profiles.list().damaged).toBe(true);
    expect(profiles.dataDir(id)).toBeNull();
  });
});

describe('opening', () => {
  it('never makes a listed folder that is gone, nor follows a link in its place', () => {
    const gone = make('Gone');
    const linked = make('Linked');
    fs.rmSync(path.join(root(), gone), { recursive: true });
    const target = path.join(userData, 'target');
    fs.renameSync(path.join(root(), linked), target);
    fs.symlinkSync(target, path.join(root(), linked), 'junction');
    expect(profiles.list().profiles.map((p) => p.missing)).toEqual([false, true, true]);
    expect(profiles.dataDir(gone)).toBeNull();
    expect(profiles.dataDir(linked)).toBeNull();
    expect(fs.existsSync(path.join(root(), gone))).toBe(false);
  });

  it('refuses a profiles folder that is a link, for old and new alike', () => {
    const id = make('Anna');
    const target = path.join(userData, 'target');
    fs.renameSync(root(), target);
    fs.symlinkSync(target, root(), 'junction');
    expect(profiles.dataDir(id)).toBeNull();
    expect(profiles.create('New')).toEqual({ problem: 'failed' });
    expect(fs.readdirSync(target)).toEqual([id]);
  });

  it('asks only when there is a choice, or a relaunch says so', () => {
    expect(profileToOpen(['app'], profiles)).toBe(MAIN);
    expect(profileToOpen(['app', '--choose-profile'], profiles)).toBeNull();
    const id = make('Anna');
    expect(profileToOpen(['app'], profiles)).toBeNull();
    expect(profileToOpen(['app', `--profile=${id}`], profiles)).toBe(id);
    expect(profileToOpen(['app', '--profile=../../etc'], profiles)).toBeNull();
    store('{');
    expect(profileToOpen(['app'], profiles)).toBeNull();
  });

  it('relaunches with the other arguments kept and one choice', () => {
    const argv = ['app', '--user-data-dir=/x', '--choose-profile', '--profile=main'];
    expect(relaunchArgs(argv, 'choose')).toEqual(['--user-data-dir=/x', '--choose-profile']);
    expect(relaunchArgs(argv, { profile: 'p-1' })).toEqual(['--user-data-dir=/x', '--profile=p-1']);
    // A library it was opened with was for the profile that is left
    const library = process.platform === 'win32' ? 'C:\\a\\b.imageprep' : '/a/b.imageprep';
    expect(relaunchArgs(['app', library], 'choose')).toEqual(['--choose-profile']);
  });
});

describe('deleting', () => {
  it('removes the folder and its entry, and leaves what a link in it points to', async () => {
    const id = make('Anna');
    const other = make('Bo');
    const pictures = path.join(userData, 'pictures');
    fs.mkdirSync(pictures);
    fs.writeFileSync(path.join(pictures, 'a.jpg'), 'mine');
    fs.symlinkSync(pictures, path.join(root(), id, 'link'), 'junction');
    expect(profiles.remove(id)).toBeNull();
    expect(names(profiles.list())).toEqual(['Main', 'Bo']);
    await vi.waitFor(() => expect(fs.readdirSync(root())).toEqual([other]));
    expect(fs.readFileSync(path.join(pictures, 'a.jpg'), 'utf8')).toBe('mine');
  });

  it('never touches the folder that all profiles share, which none of them is or has', async () => {
    const shared = profiles.installDir;
    expect(shared).toBe(path.join(userData, 'shared'));
    fs.mkdirSync(shared);
    fs.writeFileSync(path.join(shared, 'kept'), 'x');
    const ids = [make('Anna'), make('Ben')];
    for (const id of [MAIN, ...ids]) {
      const from = path.relative(profiles.dataDir(id)!, shared);
      expect(from.split(path.sep)[0]).toBe('..');
    }
    expect(profiles.dataDir('shared')).toBeNull();
    expect(profiles.remove('shared')).toBe('unknown');
    for (const id of ids) expect(profiles.remove(id)).toBeNull();
    await profiles.finishDeleting();
    // the same one for whoever opens next
    expect(new Profiles(userData, path.join(userData, 'data')).installDir).toBe(shared);
    expect(fs.readFileSync(path.join(shared, 'kept'), 'utf8')).toBe('x');
  });

  it('refuses the first library, one not listed, and one an engine still runs on', () => {
    const id = make('Anna');
    expect(profiles.remove(MAIN)).toBe('unknown');
    expect(profiles.remove('p-0000000000000000')).toBe('unknown');
    const lock = path.join(root(), id, 'library.lock');
    const engine = new DatabaseSync(lock);
    engine.exec('begin exclusive');
    expect(profiles.remove(id)).toBe('in_use');
    expect(fs.existsSync(lock)).toBe(true);
    // the file a dead engine left is no lock
    engine.close();
    expect(profiles.remove(id)).toBeNull();
  });

  it('takes only the entry of one whose folder is gone, or is a link', () => {
    const id = make('Linked');
    const target = path.join(userData, 'target');
    fs.renameSync(path.join(root(), id), target);
    fs.symlinkSync(target, path.join(root(), id), 'junction');
    expect(profiles.remove(id)).toBeNull();
    expect(names(profiles.list())).toEqual(['Main']);
    expect(fs.existsSync(path.join(target, 'imageprep.sqlite3'))).toBe(true);
  });

  it('puts the library back when the list can’t be written, so the next start erases nothing', async () => {
    const id = make('Anna');
    // The name `writeAtomically` writes under, taken by a folder with something in it
    const taken = `${file()}.${process.pid}.tmp`;
    fs.mkdirSync(path.join(taken, 'x'), { recursive: true });
    expect(profiles.remove(id)).toBe('failed');
    await profiles.finishDeleting();
    expect(profiles.list().profiles.map((p) => p.missing)).toEqual([false, false]);
    expect(fs.existsSync(path.join(root(), id, 'imageprep.sqlite3'))).toBe(true);
    // nor does a new one leave a folder behind
    expect(profiles.create('Bo')).toEqual({ problem: 'failed' });
    expect(fs.readdirSync(root())).toEqual([id]);
    fs.rmSync(taken, { recursive: true });
    expect(profiles.remove(id)).toBeNull();
  });

  it('finishes what an earlier one left, and touches nothing else', async () => {
    const id = make('Anna');
    const left = path.join(root(), '.deleting-0123456789abcdef');
    fs.mkdirSync(left);
    fs.writeFileSync(path.join(left, 'x'), 'x');
    const target = path.join(userData, 'target');
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, 'x'), 'x');
    fs.symlinkSync(target, path.join(root(), '.deleting-fedcba9876543210'), 'junction');
    fs.mkdirSync(path.join(root(), '.deleting-mine'));
    await profiles.finishDeleting();
    expect(fs.readdirSync(root()).sort()).toEqual(
      ['.deleting-fedcba9876543210', '.deleting-mine', id].sort(),
    );
    expect(fs.existsSync(path.join(target, 'x'))).toBe(true);
  });

  it('has nothing to finish on a new install', async () => {
    await profiles.finishDeleting();
    expect(fs.existsSync(root())).toBe(false);
  });
});

describe('the engine', () => {
  it('knows a profile made here by its folder, and keeps out of the whole app folder', async () => {
    // The engine is told only its data folder (`storage/src/files.ts`): a change of layout must change both
    const source = path.resolve(__dirname, '../../../engine/packages/storage/src/files.ts');
    const { appFolder } = (await import(source)) as { appFolder(dir: string): string };
    const id = make('Anna');
    expect(appFolder(profiles.dataDir(id)!)).toBe(userData);
    expect(appFolder(path.join(userData, 'data'))).toBe(userData);
  });
});
