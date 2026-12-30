// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// An error that is not "no such file" (permission, I/O) cannot be provoked the same way on every OS, so the
// filesystem call is replaced here: `stat` must rethrow it, `open` must report `io`, never `not_found`.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const failWith = vi.hoisted(() => ({ code: '' }));

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  const fail = <T extends (...args: never[]) => unknown>(fn: T) =>
    ((...args: Parameters<T>) => {
      if (failWith.code) {
        return Promise.reject(Object.assign(new Error(failWith.code), { code: failWith.code }));
      }
      return fn(...args);
    }) as T;
  return { ...real, stat: fail(real.stat), open: fail(real.open) };
});

const { StorageError, createLibrary } = await import('../src/index.js');

afterEach(() => {
  failWith.code = '';
});

describe('errors that are not a missing file', () => {
  it.each(['EACCES', 'EIO', 'EPERM'])('%s: stat rethrows, open is io', async (errno) => {
    const lib = createLibrary({ root: path.join(mkdtempSync(path.join(tmpdir(), 'lib-')), 'l') });
    await lib.start();
    await lib.put('1/a', Buffer.from('x'));
    failWith.code = errno;
    await expect(lib.stat('1/a')).rejects.toMatchObject({ code: errno });
    await expect(lib.open('1/a')).rejects.toMatchObject({ code: 'io' });
    await expect(lib.open('1/a')).rejects.toBeInstanceOf(StorageError);
  });

  it('ENOENT and ENOTDIR are a missing file', async () => {
    const lib = createLibrary({ root: path.join(mkdtempSync(path.join(tmpdir(), 'lib-')), 'l') });
    await lib.start();
    for (const errno of ['ENOENT', 'ENOTDIR']) {
      failWith.code = errno;
      expect(await lib.stat('1/a')).toBeNull();
      await expect(lib.open('1/a')).rejects.toMatchObject({ code: 'not_found' });
    }
  });
});
