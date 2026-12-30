// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The storage-level cases of import by path: opening a regular file, inside the data folder, free space.
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FREE_SPACE_MARGIN,
  Refused,
  StorageError,
  appFolder,
  checkFreeSpace,
  insideDataDir,
  openRegularFile,
} from '../src/index.js';
import { isDevicePath } from '../src/files.js';

const dir = mkdtempSync(path.join(tmpdir(), 'files-'));
const data = path.join(dir, 'data');
mkdirSync(path.join(data, 'library'), { recursive: true });
const dataDirs = [data];
const posix = process.platform !== 'win32';

const refusal = async (file: string) => {
  try {
    (await openRegularFile(file, { dataDirs })).handle.close();
  } catch (e) {
    expect(e).toBeInstanceOf(Refused);
    return (e as Refused).code;
  }
  return 'none';
};

describe('openRegularFile', () => {
  it('opens a regular file and reports its size', async () => {
    const f = path.join(dir, 'ok.bin');
    writeFileSync(f, 'abcd');
    const { handle, size } = await openRegularFile(f, { dataDirs });
    expect(size).toBe(4);
    await handle.close();
  });

  it.each([
    '',
    'relative/x',
    // the other OS's absolute form is relative here
    process.platform === 'win32' ? 'C:x.png' : 'C:\\x.png',
    '/a/../b',
    '/a\0b',
    // a Windows device path, in either separator
    '\\\\?\\C:\\x.png',
    '\\\\.\\PhysicalDrive0',
    '//?/C:/x.png',
    '//./pipe/x',
  ])('refuses the path %j', async (p) => {
    expect(await refusal(p)).toBe('invalid_path');
  });

  it('takes a network share: only device prefixes are refused', () => {
    for (const unc of ['\\\\server\\share\\x.png', '//server/share/x.png', '\\\\host\\s\\.x']) {
      expect(isDevicePath(unc)).toBe(false);
    }
    for (const device of ['\\\\?\\UNC\\server\\share', '\\\\.\\COM1', '//?/x', '/\\./x']) {
      expect(isDevicePath(device)).toBe(true);
    }
  });

  it('not found, directory, symlink', async () => {
    expect(await refusal(path.join(dir, 'missing'))).toBe('not_found');
    expect(await refusal(dir)).toBe('directory');
    const target = path.join(dir, 't.bin');
    writeFileSync(target, 'x');
    const link = path.join(dir, 'link.bin');
    symlinkSync(target, link);
    expect(await refusal(link)).toBe('symlink');
  });

  it.skipIf(!posix || process.getuid?.() === 0)(
    'a file under an unreadable folder is unreadable; an unreadable file is too',
    async () => {
      const f = path.join(dir, 'secret.bin');
      writeFileSync(f, 'x');
      chmodSync(f, 0);
      expect(await refusal(f)).toBe('unreadable');
      chmodSync(f, 0o600);
      const locked = path.join(dir, 'locked');
      mkdirSync(locked);
      writeFileSync(path.join(locked, 'a'), 'x');
      chmodSync(locked, 0);
      expect(await refusal(path.join(locked, 'a'))).toBe('unreadable');
      chmodSync(locked, 0o700);
    },
  );

  it.skipIf(!posix)('a pipe is not a regular file', async () => {
    const fifo = path.join(dir, 'pipe');
    execFileSync('mkfifo', [fifo]);
    expect(await refusal(fifo)).toBe('not_regular');
  });

  it.skipIf(!posix)('a device is not a regular file', async () => {
    expect(await refusal('/dev/null')).toBe('not_regular');
  });

  it('the data folder and the library are not importable', async () => {
    const f = path.join(data, 'library', 'x.png');
    writeFileSync(f, 'x');
    expect(await refusal(f)).toBe('inside_library');
  });

  it('a path through a link into the data folder is inside it', () => {
    symlinkSync(data, path.join(dir, 'to-data'), 'junction');
    expect(insideDataDir(path.join(dir, 'to-data', 'new-file'), dataDirs)).toBe(true);
    expect(insideDataDir(path.join(dir, 'elsewhere', 'x'), dataDirs)).toBe(false);
  });

  it('a dir that does not exist counts as inside (any error is inside)', () => {
    expect(insideDataDir(path.join(dir, 'x'), [path.join(dir, 'no-such-dir')])).toBe(true);
  });
});

describe('free space', () => {
  it('accepts a small need and refuses an impossible one (insufficient_space)', async () => {
    await checkFreeSpace(dir, 1);
    await expect(checkFreeSpace(dir, Number.MAX_SAFE_INTEGER)).rejects.toMatchObject({
      code: 'insufficient_space',
    });
    expect(FREE_SPACE_MARGIN).toBe(64 * 1024 * 1024);
  });

  it('a missing folder is io', async () => {
    await expect(checkFreeSpace(path.join(dir, 'gone'), 1)).rejects.toBeInstanceOf(StorageError);
  });
});

describe('openRegularFile within a folder', () => {
  const root = path.join(dir, 'within');
  const outside = path.join(dir, 'beyond');
  mkdirSync(path.join(root, 'sub'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(path.join(root, 'sub', 'in.bin'), 'in');
  writeFileSync(path.join(root, '..odd'), 'odd');
  writeFileSync(path.join(outside, 'out.bin'), 'out');
  symlinkSync(outside, path.join(root, 'away'), 'junction');

  const open = async (file: string, within: string) => {
    try {
      await (await openRegularFile(file, { dataDirs, within })).handle.close();
    } catch (e) {
      return (e as Refused).code;
    }
    return 'none';
  };

  it('opens a file in the folder, a name that starts with two dots included', async () => {
    expect(await open(path.join(root, 'sub', 'in.bin'), root)).toBe('none');
    expect(await open(path.join(root, '..odd'), root)).toBe('none');
  });

  it('refuses a file a link leads outside the folder, and one that is not in it at all', async () => {
    expect(await open(path.join(root, 'away', 'out.bin'), root)).toBe('changed');
    expect(await open(path.join(outside, 'out.bin'), root)).toBe('changed');
    expect(await open(path.join(root, 'sub', 'in.bin'), path.join(root, 'gone'))).toBe('changed');
  });
});

describe('appFolder', () => {
  it('is the whole app folder for a profile, and for the first library once there are profiles', () => {
    const app = mkdtempSync(path.join(tmpdir(), 'app-'));
    const first = path.join(app, 'data');
    expect(appFolder(first)).toBe(first);
    mkdirSync(path.join(app, 'profiles'));
    expect(appFolder(first)).toBe(app);
    expect(appFolder(path.join(app, 'profiles', 'p-0123456789abcdef'))).toBe(app);
  });

  it('is the data folder itself for any other shape', () => {
    for (const other of ['/x/engine-data', '/x/profiles/mine', '/x/p-0123456789abcdef'])
      expect(appFolder(path.resolve(other))).toBe(path.resolve(other));
  });
});
