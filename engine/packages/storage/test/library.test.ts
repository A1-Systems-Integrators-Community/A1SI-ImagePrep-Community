// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The library's storage: keys, atomic writes, bounded reads, deletes, the temp sweep.
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
  existsSync,
  statSync,
  realpathSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { StorageError, createLibrary, type LibraryFiles } from '../src/index.js';
import { limit } from '../../../test/machine.mjs';

let dir: string;
let root: string;
let lib: LibraryFiles;
beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'lib-'));
  root = path.join(dir, 'library');
  lib = createLibrary({ root });
  await lib.start();
});
afterEach(() => undefined);

const text = async (key: string) => (await lib.read(key, 1 << 20)).toString();
const code = async (p: Promise<unknown> | (() => unknown)) => {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    return (e as StorageError).code;
  }
  return 'none';
};

describe('keys', () => {
  it.each([
    '',
    '/etc/passwd',
    '../outside',
    '1/../../outside',
    '1/./a',
    '1//a',
    '1/a/',
    '..',
    '.',
    '1\\a',
    'C:/Windows/x',
    '1/a:stream',
    '1/a\0b',
    // what Windows would turn into a device or a different name
    'CON',
    '1/con.png',
    '1/NUL.tar.gz',
    '1/COM1',
    '1/lpt9.txt',
    '1/conin$',
    '1/COM\u00b9',
    '1/aux .png',
    '1/a.',
    '1/a ',
  ])('refuses %j', async (key) => {
    expect(await code(() => lib.path(key))).toBe('invalid_key');
  });

  it('refuses a symlink out of the library', () => {
    const outside = path.join(dir, 'outside');
    mkdirSync(outside);
    symlinkSync(outside, path.join(root, '1'));
    expect(() => lib.path('1/a')).toThrow(StorageError);
  });

  it('keeps an ordinary key inside', () => {
    const resolved = lib.path('1/abc/photo.jpg');
    expect(path.relative(realpathSync.native(root), resolved)).toBe(
      path.join('1', 'abc', 'photo.jpg'),
    );
    expect(path.isAbsolute(resolved)).toBe(true);
  });

  it.each([
    '1/a.png',
    '10/outputs/uuid/thumb_96_x.webp',
    '1/ünï code.jpg',
    '1/console.png',
    '1/con-x.png',
    '1/COM10',
  ])('accepts %s', async (key) => {
    await lib.put(key, Buffer.from('x'));
    expect(await text(key)).toBe('x');
  });

  it('refuses a non-string key and a root that cannot resolve', async () => {
    expect(await code(() => lib.path(5 as unknown as string))).toBe('invalid_key');
    symlinkSync(path.join(dir, 'loop-b'), path.join(dir, 'loop-a'));
    symlinkSync(path.join(dir, 'loop-a'), path.join(dir, 'loop-b'));
    const odd = createLibrary({ root: path.join(dir, 'loop-a') });
    expect(await code(() => odd.path('1/a'))).toBe('invalid_key');
  });
});

describe('write', () => {
  it('writes bytes and streams, hashing and counting', async () => {
    const a = await lib.put('1/a/bytes', Buffer.from('hello'));
    const b = await lib.put(
      '1/a/stream',
      Readable.from([Buffer.from('from '), Buffer.from('a stream')]),
    );
    expect(a).toEqual({ size: 5, sha256: createHash('sha256').update('hello').digest('hex') });
    expect(b.size).toBe(13);
    expect(await text('1/a/stream')).toBe('from a stream');
  });

  it('creates private folders and files', async () => {
    await lib.put('1/a/x', Buffer.from('x'));
    if (process.platform !== 'win32') {
      expect(statSync(path.join(root, '1/a/x')).mode & 0o777).toBe(0o600);
      expect(statSync(path.join(root, '1/a')).mode & 0o777).toBe(0o700);
    }
  });

  it('replaces whole', async () => {
    await lib.put('1/a', Buffer.from('old content'));
    await lib.put('1/a', Buffer.from('new'));
    expect(await text('1/a')).toBe('new');
  });

  it('a failed write leaves the old file and no temporary file', async () => {
    await lib.put('1/a', Buffer.from('old'));
    const broken = new Readable({
      read() {
        this.destroy(new Error('disk went away'));
      },
    });
    await expect(lib.put('1/a', broken)).rejects.toThrow('disk went');
    expect(await text('1/a')).toBe('old');
    expect(readdirSync(path.join(root, '1'))).toEqual(['a']);
  });

  it('refuses data over maxBytes and leaves nothing', async () => {
    expect(await code(lib.put('1/a', Buffer.alloc(11), { maxBytes: 10 }))).toBe('too_large');
    expect(
      await code(
        lib.put('1/a', Readable.from([Buffer.alloc(6), Buffer.alloc(6)]), { maxBytes: 10 }),
      ),
    ).toBe('too_large');
    expect(existsSync(path.join(root, '1/a'))).toBe(false);
    expect(readdirSync(path.join(root, '1'))).toEqual([]);
  });

  it('survives its folder being removed after creation (the temp open retries once)', async () => {
    await lib.put('1/a/x', Buffer.from('x'));
    await lib.delete('1/a/x');
    await lib.put('1/a/y', Buffer.from('y'));
    expect(await text('1/a/y')).toBe('y');
  });

  it('a write error that is not a missing folder is thrown', async () => {
    writeFileSync(path.join(root, 'blocker'), 'x');
    await expect(lib.put('blocker/a', Buffer.from('x'))).rejects.toThrow();
  });
});

describe('read', () => {
  it('refuses a file past the limit before reading it', async () => {
    await lib.put('1/a', Buffer.alloc(100));
    expect(await code(lib.read('1/a', 10))).toBe('too_large');
    expect((await lib.read('1/a', 100)).length).toBe(100);
  });

  it('a missing file is not_found; a folder is too', async () => {
    expect(await code(lib.read('1/missing', 10))).toBe('not_found');
    expect(await lib.exists('1/missing')).toBe(false);
    await lib.put('1/d/x', Buffer.from('x'));
    expect(await code(lib.open('1/d'))).toBe('not_found');
    expect(await lib.stat('1/d')).toBeNull();
  });

  it('opens a stream with the size of the same descriptor', async () => {
    await lib.put('1/a', Buffer.from('12345'));
    const { stream, size } = await lib.openSized('1/a');
    const chunks: Buffer[] = [];
    for await (const c of stream) chunks.push(c as Buffer);
    expect(size).toBe(5);
    expect(Buffer.concat(chunks).toString()).toBe('12345');
    const plain = await lib.open('1/a');
    plain.destroy();
    const s = await lib.stat('1/a');
    expect(s?.size).toBe(5);
    expect(await lib.exists('1/a')).toBe(true);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'an unreadable file is io',
    async () => {
      await lib.put('1/a', Buffer.from('x'));
      const { chmodSync } = await import('node:fs');
      chmodSync(path.join(root, '1/a'), 0);
      expect(await code(lib.open('1/a'))).toBe('io');
      chmodSync(path.join(root, '1/a'), 0o600);
    },
  );

  // Windows has no FIFOs in the filesystem (its named pipes live in \\.\pipe\, outside any folder), so a key
  // cannot name one there.
  it.skipIf(process.platform === 'win32')(
    'a FIFO planted in the library cannot block a read (O_NONBLOCK, then not a regular file)',
    async () => {
      const { execFileSync } = await import('node:child_process');
      const { mkdirSync } = await import('node:fs');
      mkdirSync(path.join(root, '1'), { recursive: true });
      execFileSync('mkfifo', [path.join(root, '1', 'pipe.png')]);
      // no writer ever opens the other end: a blocking open would hang here until the test times out
      expect(await code(lib.read('1/pipe.png', 10))).toBe('not_found');
      expect(await code(lib.open('1/pipe.png'))).toBe('not_found');
      expect(await code(lib.openSized('1/pipe.png'))).toBe('not_found');
      expect(await lib.stat('1/pipe.png')).toBeNull();
    },
    // A regression hangs for ever, so any timeout proves it; no elapsed-time assertion depends on the machine's speed.
    limit(30_000),
  );

  it('a file used as a folder is missing on every OS (POSIX ENOTDIR, Windows ENOENT)', async () => {
    writeFileSync(path.join(root, 'f'), 'x');
    expect(await lib.stat('f/g')).toBeNull();
    expect(await code(lib.open('f/g'))).toBe('not_found');
  });
});

describe('delete, sweep, space', () => {
  it('removes the file and the folders it empties, never the root', async () => {
    await lib.put('1/a/b/c.png', Buffer.from('x'));
    await lib.delete('1/a/b/c.png');
    expect(existsSync(path.join(root, '1'))).toBe(false);
    expect(existsSync(root)).toBe(true);
  });

  it('keeps a folder with other files; a missing file is fine', async () => {
    await lib.put('1/a/x', Buffer.from('x'));
    await lib.put('1/a/y', Buffer.from('y'));
    await lib.delete('1/a/x');
    await lib.delete('1/a/x');
    expect(await text('1/a/y')).toBe('y');
  });

  it('refuses a key outside the library', async () => {
    expect(await code(lib.delete('../x'))).toBe('invalid_key');
  });

  it('sweeps leftover temp files at start', async () => {
    mkdirSync(path.join(root, '1/a'), { recursive: true });
    writeFileSync(path.join(root, '1/a/.tmp-dead'), 'x');
    writeFileSync(path.join(root, '1/a/keep'), 'x');
    await lib.start();
    expect(readdirSync(path.join(root, '1/a'))).toEqual(['keep']);
    expect(await createLibrary({ root: path.join(dir, 'nope') }).sweepTemp()).toBe(0);
  });

  it('reports free bytes', async () => {
    expect(await lib.freeBytes()).toBeGreaterThan(0);
  });
});
