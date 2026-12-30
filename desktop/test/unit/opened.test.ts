// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import type { lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { look, openablePath, openedFiles, openedFromArgs } from '../../src/opened';

const char = (code: number) => String.fromCodePoint(code);

describe('the name of a file to open', () => {
  it.each([
    ['darwin', '/Users/anna/Holiday 2026.imageprep'],
    ['linux', '/home/anna/Bücher/日本.IMAGEPREP'],
    ['win32', 'C:\\Users\\Anna\\library.imageprep'],
    ['win32', '\\\\server\\share\\library.imageprep'],
  ] as const)('is taken on %s: %s', (platform, file) => {
    expect(openablePath(file, platform)).toBe(file);
  });

  it.each([
    ['nothing', ''],
    ['something else than text', { open: '/a.imageprep' }],
    ['another kind of file', '/a/library.zip'],
    ['a name that is only the ending', '/a/.imageprep'],
    ['the ending hidden before another', '/a/library.imageprep.sh'],
    ['a relative path', 'a/library.imageprep'],
    ['a step up', '/a/../b/library.imageprep'],
    ['a doubled separator', '/a//library.imageprep'],
    ['a server on POSIX', '//server/share/library.imageprep'],
    ['an address', 'file:///a/library.imageprep'],
    ['a NUL', '/a/x\0.imageprep'],
    ['a line break', '/a/x\n.imageprep'],
    ['a C1 control', `/a/x${char(0x85)}.imageprep`],
    ['a line separator', `/a/x${char(0x2028)}.imageprep`],
    ['half a character', '/a/x\ud800.imageprep'],
    ['too long a path', `/${'a'.repeat(4100)}.imageprep`],
  ])('is refused: %s', (_name, value) => {
    expect(openablePath(value, 'linux')).toBeNull();
  });

  it.each([
    'C:/Users/library.imageprep',
    'C:library.imageprep',
    'C:\\a\\file.txt:x.imageprep',
    '\\\\?\\C:\\a\\library.imageprep',
    '\\\\.\\pipe\\library.imageprep',
    '\\\\server\\library.imageprep',
    '\\library.imageprep',
    '/a/library.imageprep',
    'C:\\a\\..\\library.imageprep',
  ])('is refused on Windows: %s', (file) => {
    expect(openablePath(file, 'win32')).toBeNull();
  });
});

describe('the command line', () => {
  it('gives the first library named, wherever it is, and no switch', () => {
    const argv = [
      '/opt/app',
      '--x=/a/no.imageprep',
      '-/a/no.imageprep',
      'b.imageprep',
      '/a/1.imageprep',
    ];
    expect(openedFromArgs([...argv, '/a/2.imageprep'], 'linux')).toBe('/a/1.imageprep');
  });

  it('is not the program itself, and says nothing on macOS, which has its own way', () => {
    expect(openedFromArgs(['/opt/app.imageprep'], 'linux')).toBeNull();
    expect(openedFromArgs(['/app', '/a/1.imageprep'], 'darwin')).toBeNull();
  });
});

describe('a look at the file', () => {
  let dir: string;
  const put = (name: string, bytes: number) => {
    const file = path.join(dir, name);
    writeFileSync(file, Buffer.alloc(bytes));
    return file;
  };
  beforeEach(() => (dir = mkdtempSync(path.join(tmpdir(), 'imageprep-opened-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('knows a file again, and one that was changed since', async () => {
    const file = put('a.imageprep', 30);
    const first = await look(file);
    expect(first).toMatchObject({ bytes: 30 });
    expect(await look(file)).toEqual(first);
    put('a.imageprep', 31);
    expect(await look(file)).not.toEqual(first);
  });

  it.runIf(process.platform !== 'win32')('follows no link', async () => {
    const link = path.join(dir, 'link.imageprep');
    symlinkSync(put('a.imageprep', 30), link);
    expect(await look(link)).toBe('not_a_file');
  });

  it('refuses a folder, a file too small to be one, and one that is gone', async () => {
    expect(await look(dir)).toBe('not_a_file');
    expect(await look(put('small.imageprep', 21))).toBe('not_a_file');
    expect(await look(path.join(dir, 'gone.imageprep'))).toBe('missing');
  });

  it('waits for no server that is away, and keeps no more than two questions to one open', async () => {
    const answers: (() => void)[] = [];
    const never = vi.fn(
      () => new Promise((_resolve, reject) => answers.push(() => reject(new Error('gone')))),
    );
    const ask = never as unknown as typeof lstat;
    expect(await look('/a.imageprep', 5, ask)).toBe('no_answer');
    expect(await look('/a.imageprep', 5, ask)).toBe('no_answer');
    expect(never).toHaveBeenCalledTimes(1);
    expect(await look('/b.imageprep', 5, ask)).toBe('no_answer');
    expect(await look('/c.imageprep', 5, ask)).toBe('no_answer');
    expect(never).toHaveBeenCalledTimes(2);
    for (const answer of answers) answer();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await look(put('d.imageprep', 30))).toMatchObject({ bytes: 30 });
  });
});

describe('the file that waits', () => {
  const setup = () => {
    const state = { at: 0 };
    const deps = { offer: vi.fn(), log: vi.fn(), platform: 'linux' as const, now: () => state.at };
    return { state, deps, opened: openedFiles(deps) };
  };

  it('is told of, given once, and is the newest of those that came', () => {
    const { deps, opened } = setup();
    opened.arrive('/a/1.imageprep');
    opened.arrive('/a/2.imageprep');
    expect(deps.offer).toHaveBeenCalledTimes(2);
    expect(opened.waits()).toBe(true);
    expect(opened.take()).toEqual({ file: '/a/2.imageprep', others: 1 });
    expect(opened.waits()).toBe(false);
    expect(opened.take()).toBeNull();
  });

  it('is nothing with another shape of name, and no name is ever logged', () => {
    const { deps, opened } = setup();
    opened.arrive('/a/picture.jpg');
    opened.arrive(undefined);
    expect(opened.waits()).toBe(false);
    opened.arrive('/a/secret-name.imageprep');
    expect(deps.log.mock.calls.flat().join('\n')).not.toMatch(/picture|secret-name/);
  });

  it('is dropped after ten minutes, or when the app leaves the profile', () => {
    const { state, opened } = setup();
    opened.arrive('/a/1.imageprep');
    state.at = 10 * 60_000;
    expect(opened.waits()).toBe(true);
    state.at += 1;
    expect(opened.take()).toBeNull();
    opened.arrive('/a/1.imageprep');
    opened.forget();
    expect(opened.take()).toBeNull();
  });

  it('opened twice is one file, with no others', () => {
    const { opened } = setup();
    opened.arrive('/a/1.imageprep');
    opened.arrive('/a/1.imageprep');
    expect(opened.take()).toEqual({ file: '/a/1.imageprep', others: 0 });
  });

  it('is followed by the last other that came during its question, once it is imported', () => {
    const { deps, opened } = setup();
    opened.arrive('/a/1.imageprep');
    opened.take();
    opened.arrive('/a/2.imageprep');
    opened.arrive('/a/3.imageprep');
    opened.arrive('/a/1.imageprep');
    expect(deps.offer).toHaveBeenCalledTimes(1);
    expect(opened.waits()).toBe(false);
    opened.asked('imported');
    expect(deps.offer).toHaveBeenCalledTimes(2);
    expect(opened.take()?.file).toBe('/a/3.imageprep');
    // After a Cancel nothing follows by itself
    opened.arrive('/a/4.imageprep');
    opened.asked('left');
    expect(opened.waits()).toBe(false);
  });

  it('may be opened again at once when what it was refused for has ended', () => {
    const { opened } = setup();
    for (let i = 0; i < 3; i += 1) {
      opened.arrive('/a/1.imageprep');
      opened.take();
      opened.asked('busy');
      if (i < 2) opened.free();
    }
    opened.arrive('/a/1.imageprep');
    expect(opened.waits()).toBe(false);
    opened.free();
    opened.arrive('/a/1.imageprep');
    expect(opened.waits()).toBe(true);
  });

  it('is asked about again after the profile was left with a question open', () => {
    const { opened } = setup();
    opened.arrive('/a/1.imageprep');
    opened.take();
    opened.forget();
    opened.arrive('/a/1.imageprep');
    expect(opened.waits()).toBe(true);
  });

  it('is left for two seconds after a Cancel, and for ten minutes after the third in ten', () => {
    const { state, opened } = setup();
    const cancelled = () => {
      opened.arrive('/a/1.imageprep');
      const asked = opened.take() !== null;
      if (asked) opened.asked('left');
      return asked;
    };
    expect(cancelled()).toBe(true);
    state.at += 1_999;
    expect(cancelled()).toBe(false);
    state.at += 1;
    expect(cancelled()).toBe(true);
    state.at += 2_000;
    expect(cancelled()).toBe(true);
    state.at += 10 * 60_000 - 1;
    expect(cancelled()).toBe(false);
    state.at += 1;
    expect(cancelled()).toBe(true);
  });
});
