// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MIN_SIZE } from '../../src/frame';
import { DEFAULT_SIZE, load, restore, save, type Rect } from '../../src/window-state';

const screen1: Rect = { x: 0, y: 0, width: 1920, height: 1040 };
const screen2: Rect = { x: 1920, y: 0, width: 1280, height: 1000 };
const fallback = { ...DEFAULT_SIZE, maximized: false };

describe('restore', () => {
  it('opens where it was left, on a screen that is still there', () => {
    expect(
      restore({ x: 100, y: 80, width: 1100, height: 700, maximized: false }, [screen1]),
    ).toEqual({
      x: 100,
      y: 80,
      width: 1100,
      height: 700,
      maximized: false,
    });
  });

  it('remembers the second screen, and maximised', () => {
    const state = restore({ x: 2000, y: 50, width: 1000, height: 650, maximized: true }, [
      screen1,
      screen2,
    ]);
    expect(state).toMatchObject({ x: 2000, y: 50, maximized: true });
  });

  it('centres it, keeping its size, when its screen is gone', () => {
    const state = restore({ x: 2000, y: 50, width: 1000, height: 650, maximized: false }, [
      screen1,
    ]);
    expect(state).toEqual({ width: 1000, height: 650, maximized: false });
  });

  it('centres a window whose title bar is off the screen, however far down it was dragged', () => {
    for (const [x, y] of [
      [100, 5000],
      [100, -300],
      [-3000, 100],
      [1900, 100],
    ]) {
      const state = restore({ x, y, width: 1000, height: 650, maximized: false }, [screen1]);
      expect(state.x, `${x},${y}`).toBeUndefined();
    }
  });

  it('keeps a window that hangs a little over an edge but can still be grabbed', () => {
    expect(
      restore({ x: -400, y: 10, width: 1000, height: 650, maximized: false }, [screen1]).x,
    ).toBe(-400);
  });

  it('never opens smaller than the app can be laid out in, or larger than the screen', () => {
    const small = restore({ x: 0, y: 0, width: 200, height: 100, maximized: false }, [screen1]);
    expect([small.width, small.height]).toEqual([MIN_SIZE.width, MIN_SIZE.height]);
    const huge = restore({ x: 0, y: 0, width: 90_000, height: 90_000, maximized: false }, [
      screen1,
    ]);
    expect([huge.width, huge.height]).toEqual([screen1.width, screen1.height]);
  });

  it('falls back to the default for anything that is not a saved window', () => {
    for (const bad of [
      null,
      undefined,
      3,
      'x',
      [],
      {},
      { width: 'wide', height: 700 },
      { width: NaN, height: 700 },
      { width: 900 },
    ]) {
      expect(restore(bad, [screen1]), JSON.stringify(bad)).toEqual(fallback);
    }
    expect(restore({ width: 1000, height: 700 }, [])).toEqual(fallback);
  });

  it('holds the size to the screen it was left on, not to the primary one', () => {
    const big: Rect = { x: 1920, y: 0, width: 3840, height: 2100 };
    const state = restore({ x: 2000, y: 50, width: 2400, height: 1300, maximized: false }, [
      screen1,
      big,
    ]);
    expect([state.width, state.height]).toEqual([2400, 1300]);
    // The same size with nowhere to go on the big screen opens on the primary one, and is held to it
    const home = restore({ x: 100, y: 50, width: 2400, height: 1300, maximized: false }, [
      screen1,
      big,
    ]);
    expect([home.width, home.height]).toEqual([screen1.width, screen1.height]);
  });

  it('fits a first launch to a small screen', () => {
    const laptop: Rect = { x: 0, y: 0, width: 1366, height: 728 };
    const state = restore(null, [laptop]);
    expect([state.width, state.height]).toEqual([1280, 728]);
  });

  it('keeps a place whose top edge is a pixel or two above the screen: it can still be grabbed', () => {
    expect(
      restore({ x: 100, y: -2, width: 1000, height: 650, maximized: false }, [screen1]).y,
    ).toBe(-2);
  });

  it('takes maximised only when it is exactly true, and a place only when both are numbers', () => {
    expect(restore({ width: 1000, height: 700, maximized: 'yes' }, [screen1]).maximized).toBe(
      false,
    );
    const half = restore({ x: 100, y: 'a', width: 1000, height: 700, maximized: false }, [screen1]);
    expect(half.x).toBeUndefined();
    expect(half.y).toBeUndefined();
  });
});

describe('load and save', () => {
  const dirs: string[] = [];
  const folder = () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'imageprep-window-'));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  it('keeps what it is given, through a file with nothing half-written left beside it', () => {
    const file = path.join(folder(), 'window-state.json');
    save(file, { x: 5, y: 6, width: 1200, height: 800, maximized: true });
    expect(load(file)).toEqual({ x: 5, y: 6, width: 1200, height: 800, maximized: true });
    expect(existsSync(`${file}.part`)).toBe(false);
  });

  it('makes the folder it is kept in, and writes for its owner alone', () => {
    const file = path.join(folder(), 'a', 'b', 'window-state.json');
    save(file, { width: 1000, height: 700, maximized: false });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ width: 1000 });
    if (process.platform !== 'win32') {
      expect(statSync(file).mode & 0o077).toBe(0);
    }
  });

  it('reads nothing from a link, a file that is too big or one that is not a file', () => {
    const dir = folder();
    const real = path.join(dir, 'real.json');
    save(real, { width: 1000, height: 700, maximized: false });
    symlinkSync(real, path.join(dir, 'link.json'));
    expect(load(path.join(dir, 'link.json'))).toBeNull();
    writeFileSync(
      path.join(dir, 'big.json'),
      JSON.stringify({ width: 1000, height: 700, pad: 'x'.repeat(5000) }),
    );
    expect(load(path.join(dir, 'big.json'))).toBeNull();
    expect(load(dir)).toBeNull();
  });

  it('never writes through a link left at its temporary name', () => {
    const dir = folder();
    const victim = path.join(dir, 'victim.txt');
    writeFileSync(victim, 'keep me');
    const file = path.join(dir, 'window-state.json');
    symlinkSync(victim, `${file}.part`);
    save(file, { width: 1000, height: 700, maximized: false });
    expect(readFileSync(victim, 'utf8')).toBe('keep me');
    expect(load(file)).toMatchObject({ width: 1000 });
  });

  it('reads a missing or damaged file as a first launch', () => {
    const dir = folder();
    expect(load(path.join(dir, 'none.json'))).toBeNull();
    writeFileSync(path.join(dir, 'bad.json'), '{ not json');
    expect(load(path.join(dir, 'bad.json'))).toBeNull();
  });

  it('does not fail the app when it cannot write', () => {
    const dir = folder();
    // A file where the folder should be
    writeFileSync(path.join(dir, 'blocker'), 'x');
    expect(() =>
      save(path.join(dir, 'blocker', 'window-state.json'), {
        width: 1000,
        height: 700,
        maximized: false,
      }),
    ).not.toThrow();
  });
});
