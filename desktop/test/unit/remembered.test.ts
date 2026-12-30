// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { stat } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isThere, lastFolders, readAppearance, saveAppearance } from '../../src/remembered';

let dir: string;
const file = () => path.join(dir, 'kept.json');
beforeEach(() => (dir = mkdtempSync(path.join(tmpdir(), 'imageprep-kept-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the appearance', () => {
  it('is the system’s until one is chosen, and then that one', () => {
    expect(readAppearance(file())).toBe('system');
    saveAppearance(file(), 'dark');
    expect(readAppearance(file())).toBe('dark');
  });

  it.each(['{"appearance":"plaid"}', '[]', 'null', 'junk', '{"appearance":5}'])(
    'is the system’s for a file that says %s',
    (text) => {
      writeFileSync(file(), text);
      expect(readAppearance(file())).toBe('system');
    },
  );
});

describe('the last folder of each dialog', () => {
  it('is remembered by kind, over a restart too', async () => {
    const pictures = path.join(dir, 'pictures');
    mkdirSync(pictures);
    const folders = lastFolders(file());
    expect(await folders.get('pictures')).toBeUndefined();
    folders.used('pictures', pictures);
    folders.used('saved', dir);
    expect(await folders.get('pictures')).toBe(pictures);
    const later = lastFolders(file());
    expect(await later.get('pictures')).toBe(pictures);
    expect(await later.get('saved')).toBe(dir);
    expect(await later.get('sketches')).toBeUndefined();
    rmSync(pictures, { recursive: true });
    expect(await later.get('pictures')).toBeUndefined();
  });

  it('does not wait for a server that is away', async () => {
    const folders = lastFolders(undefined, () => Promise.resolve(false));
    folders.used('pictures', '/net/away');
    expect(await folders.get('pictures')).toBeUndefined();
  });

  it('asks a server that is away once, not at every dialog', async () => {
    let answer: (found: { isDirectory(): boolean }) => void = () => {};
    const look = vi.fn(
      () => new Promise((resolve) => (answer = resolve)),
    ) as unknown as typeof stat;
    expect(await isThere('/net/away', look)).toBe(false);
    expect(await isThere('/net/away', look)).toBe(false);
    expect(look).toHaveBeenCalledTimes(1);
    answer({ isDirectory: () => true });
    await new Promise((resolve) => setTimeout(resolve, 0));
    void isThere('/net/away', look);
    expect(look).toHaveBeenCalledTimes(2);
  });

  it.each(['{"pictures":"relative/folder"}', '{"pictures":["/tmp"]}', '"/tmp"', '[1]', 'junk'])(
    'takes nothing from a file that says %s',
    async (text) => {
      writeFileSync(file(), text);
      expect(await lastFolders(file()).get('pictures')).toBeUndefined();
    },
  );
});
