// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The library's files on the local disk: keys `<org id>/...` that cannot leave the
// library, atomic writes (temp + fsync + rename), bounded reads, deletes that prune empty folders, a temp sweep.
import { createHash, randomBytes } from 'node:crypto';
import { constants, realpathSync } from 'node:fs';
import {
  mkdir,
  open,
  readdir,
  rename,
  rm,
  rmdir,
  stat as fsStat,
  statfs,
  unlink,
} from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { StorageError } from './errors.js';

export const TEMP_PREFIX = '.tmp-';

export interface LibraryOptions {
  /** `<data dir>/library`. */
  root: string;
}

export interface PutOptions {
  /** Refuse (too_large) and leave nothing when the data is longer than this. */
  maxBytes?: number;
}

export interface LibraryFiles {
  readonly root: string;
  /** Atomic: written beside the key, then renamed. */
  put(
    key: string,
    data: Uint8Array | Readable,
    options?: PutOptions,
  ): Promise<{ size: number; sha256: string }>;
  open(key: string): Promise<Readable>;
  /** The size of the very file descriptor the stream reads. */
  openSized(key: string): Promise<{ stream: Readable; size: number }>;
  /** The whole file; too_large (before reading) when it is longer than `maxBytes`. */
  read(key: string, maxBytes: number): Promise<Buffer>;
  stat(key: string): Promise<{ size: number; mtimeMs: number } | null>;
  exists(key: string): Promise<boolean>;
  /** A missing file is fine; the folders it leaves empty go too (never the root). */
  delete(key: string): Promise<void>;
  /** Removes leftover `.tmp-*` files under the root; returns how many. */
  sweepTemp(): Promise<number>;
  /** Makes the root (0700) and sweeps. */
  start(): Promise<void>;
  freeBytes(): Promise<number>;
  /** The absolute path of a key; refuses anything that could leave the library. */
  path(key: string): string;
}

const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[1-9\u00b9\u00b2\u00b3])$/i;
/** A Windows device name, whatever the extension (`CON.png`) and with trailing dots or spaces. */
const isDeviceName = (part: string): boolean =>
  DEVICE.test(part.split('.', 1)[0]!.replace(/[ .]+$/, ''));

const bad = () => new StorageError('invalid_key', 'not a library key');
/** No such file: `ENOENT`, or `ENOTDIR` when a part of the key is a file (POSIX says so; Windows says `ENOENT`). */
const isNotFound = (e: unknown) => {
  const code = (e as NodeJS.ErrnoException)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
};

/**
 * realpath of the deepest ancestor that exists, with the missing rest appended. The system's own (`native`): on Windows
 * the other one leaves a short name (`RUNNER~1`) as it is, and one folder would then have two paths.
 */
export function realpathDeepest(p: string): string {
  let current = p;
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(realpathSync.native(current), ...tail.reverse());
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      const parent = path.dirname(current);
      if ((code !== 'ENOENT' && code !== 'ENOTDIR') || parent === current) throw e;
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

export function createLibrary(options: LibraryOptions): LibraryFiles {
  const root = path.resolve(options.root);

  function resolveKey(key: string): string {
    if (typeof key !== 'string') throw bad();
    const parts = key.split('/');
    if (
      parts.some(
        (p) =>
          p === '' ||
          p === '.' ||
          p === '..' ||
          /[\\\0:]/.test(p) ||
          /[ .]$/.test(p) ||
          isDeviceName(p),
      )
    )
      throw bad();
    let base: string;
    let resolved: string;
    try {
      base = realpathDeepest(root);
      resolved = realpathDeepest(path.join(root, ...parts));
    } catch {
      throw bad();
    }
    const rel = path.relative(base, resolved);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) throw bad();
    return resolved;
  }

  async function writeTemp(
    dest: string,
    data: Uint8Array | Readable,
    maxBytes: number | undefined,
  ): Promise<{ size: number; sha256: string }> {
    const dir = path.dirname(dest);
    let temp: string;
    let handle: FileHandle | undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        temp = path.join(dir, TEMP_PREFIX + randomBytes(8).toString('hex'));
        handle = await open(temp, 'wx', 0o600);
        break;
      } catch (e) {
        // a delete removed the emptied folder between the two: once more
        if (attempt === 0 && isNotFound(e)) continue;
        throw e;
      }
    }
    const hash = createHash('sha256');
    let size = 0;
    try {
      const write = async (chunk: Uint8Array) => {
        size += chunk.length;
        if (maxBytes !== undefined && size > maxBytes) throw new StorageError('too_large');
        hash.update(chunk);
        let off = 0;
        while (off < chunk.length) {
          const { bytesWritten } = await handle!.write(chunk, off, chunk.length - off);
          off += bytesWritten;
        }
      };
      if (data instanceof Uint8Array) await write(data);
      else for await (const chunk of data) await write(chunk as Uint8Array);
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(temp, dest);
      return { size, sha256: hash.digest('hex') };
    } catch (e) {
      await handle?.close().catch(() => undefined);
      await unlink(temp).catch(() => undefined);
      if (data instanceof Readable) data.destroy();
      throw e;
    }
  }

  async function openHandle(key: string) {
    const file = resolveKey(key);
    let handle: FileHandle;
    try {
      // no-follow and non-blocking where the platform has them: a planted FIFO or link cannot hang or redirect the open
      handle = await open(
        file,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
      );
    } catch (e) {
      throw isNotFound(e) ? new StorageError('not_found') : new StorageError('io');
    }
    const info = await handle.stat();
    if (!info.isFile()) {
      await handle.close();
      throw new StorageError('not_found');
    }
    return { handle, size: info.size };
  }

  const library: LibraryFiles = {
    root,
    path: resolveKey,
    put: (key, data, opts) => writeTemp(resolveKey(key), data, opts?.maxBytes),
    async open(key) {
      return (await library.openSized(key)).stream;
    },
    async openSized(key) {
      const { handle, size } = await openHandle(key);
      return { stream: handle.createReadStream({ autoClose: true }), size };
    },
    async read(key, maxBytes) {
      const { handle, size } = await openHandle(key);
      try {
        if (size > maxBytes) throw new StorageError('too_large');
        // one byte more than allowed: a file that grew since fstat is caught
        const buf = Buffer.alloc(Math.min(size, maxBytes) + 1);
        let got = 0;
        while (got < buf.length) {
          const { bytesRead } = await handle.read(buf, got, buf.length - got, got);
          if (bytesRead === 0) break;
          got += bytesRead;
        }
        if (got > maxBytes) throw new StorageError('too_large');
        return buf.subarray(0, got);
      } finally {
        await handle.close();
      }
    },
    async stat(key) {
      try {
        const s = await fsStat(resolveKey(key));
        return s.isFile() ? { size: s.size, mtimeMs: s.mtimeMs } : null;
      } catch (e) {
        if (isNotFound(e)) return null;
        throw e;
      }
    },
    async exists(key) {
      return (await library.stat(key)) !== null;
    },
    async delete(key) {
      const target = resolveKey(key);
      await rm(target, { force: true });
      const base = realpathDeepest(root);
      for (
        let dir = path.dirname(target);
        dir !== base && dir.startsWith(base);
        dir = path.dirname(dir)
      ) {
        try {
          await rmdir(dir);
        } catch {
          break;
        }
      }
    },
    async sweepTemp() {
      let removed = 0;
      const walk = async (dir: string): Promise<void> => {
        let entries;
        try {
          entries = await readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) await walk(full);
          else if (entry.isFile() && entry.name.startsWith(TEMP_PREFIX)) {
            await unlink(full).then(
              () => removed++,
              () => undefined,
            );
          }
        }
      };
      await walk(root);
      return removed;
    },
    async start() {
      await mkdir(root, { recursive: true, mode: 0o700 });
      await library.sweepTemp();
    },
    async freeBytes() {
      const s = await statfs(root);
      return Number(s.bavail) * Number(s.bsize);
    },
  };
  return library;
}
