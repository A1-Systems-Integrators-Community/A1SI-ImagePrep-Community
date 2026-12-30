// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Private working folders. A worker (and a caller that needs a worker's output files) gets a folder that only this
 * user can enter, named so a later start can tell whose it was; it is removed after the work, and a folder left by a
 * process that died is swept at the next start.
 */
import {
  chmodSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { lstat, open, rm, type FileHandle } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkOptionalLimit } from './limits.js';
import { plainRealPath } from './profiles.js';

export const WORKDIR_PREFIX = 'imageprep-worker-';

/** A fresh 0700 folder (its real path) `<root>/imageprep-worker-<host pid>-<random>`; the root is made (0700) if missing. */
export function makeWorkDir(root: string = os.tmpdir(), hostPid: number = process.pid): string {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  // The real path: a worker's permission names it, and `/var` is a link on macOS.
  return plainRealPath(mkdtempSync(path.join(root, `${WORKDIR_PREFIX}${hostPid}-`)));
}

/** Gives the owner back access to a tree a worker locked (`chmod 000` on a folder it made); links are not followed. */
function unlock(dir: string): void {
  try {
    chmodSync(dir, 0o700);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) unlock(full);
      else if (!entry.isSymbolicLink()) chmodSync(full, 0o600);
    }
  } catch {
    // best effort: the removal that follows says whether it worked
  }
}

/**
 * A folder from `root`, or from the OS temp folder when `root`'s path has a comma or a star in it (the permission flags
 * cannot carry either); an error when neither is usable.
 */
export function makeSafeWorkDir(root?: string): string {
  for (const candidate of [root, os.tmpdir()]) {
    if (!candidate) continue;
    const dir = makeWorkDir(candidate);
    if (!/[,*]/.test(dir)) return dir;
    removeWorkDir(dir);
  }
  throw new Error('no temporary folder without a comma or a star in its path');
}

/** Removes a folder and what a worker left in it; never throws. True when it is gone. */
export function removeWorkDir(dir: string): boolean {
  for (const attempt of [0, 1]) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return true;
    } catch {
      if (attempt === 0) unlock(dir);
    }
  }
  return false;
}

/** For a folder that would not go (Windows keeps an open file): tries again a few times, a second apart. */
export function removeWorkDirSoon(dir: string, tries = 5, delayMs = 1000): void {
  if (tries <= 0) return;
  setTimeout(() => {
    if (!removeWorkDir(dir)) removeWorkDirSoon(dir, tries - 1, delayMs);
  }, delayMs).unref();
}

/**
 * A path a worker named, resolved inside `folder` or refused: relative, no `..`, no absolute or drive path, and an
 * existing entry that is not a link. Never trust a path out of a worker message without this.
 */
export function resolveInside(folder: string, name: string): string {
  if (typeof name !== 'string' || name === '' || name.includes('\0')) throw new Error('bad name');
  if (path.isAbsolute(name) || /^[A-Za-z]:/.test(name) || name.startsWith('\\'))
    throw new Error('not relative');
  const full = path.resolve(folder, name);
  const rel = path.relative(folder, full);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel))
    throw new Error('outside the folder');
  const stat = lstatSync(full, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) throw new Error('a link');
  return full;
}

export const STAGED_NAME = 'input.bin';

export interface StageOptions {
  /** The staged file's name in the folder (default `input.bin`). */
  name?: string;
  /** A source that is (or grows) bigger than this is refused, and the partial copy removed. */
  maxBytes?: number;
  /** Stops the copy (checked before the open and after every 1 MiB read): a cancel or a deadline during staging. */
  signal?: AbortSignal;
  /** For tests: runs between the `lstat` and the `open`, where a link or FIFO could be swapped in. */
  beforeOpen?: () => void | Promise<void>;
}

/** Read flags: a link as the last part is refused by the OS (POSIX), a FIFO does not block the open. */
const STAGE_READ_FLAGS =
  constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const STAGE_CHUNK = 1 << 20;

/**
 * Puts the user's file in the private folder as a regular file under a fixed neutral name and returns where and how
 * big. Everything after this (the header probe, the decode) reads the STAGED copy: a swap of the original
 * between probe and decode, a link to `~/.ssh`, a file that names its neighbours, and a path with a comma or a star in it
 * all stop mattering.
 *
 * The source is opened once (`O_NOFOLLOW | O_NONBLOCK` where the OS has them) and judged by `fstat` on that descriptor:
 * anything but a regular file (a link, FIFO, socket, device, folder) is refused, and the bytes are copied from that
 * same descriptor, asynchronously, so a large file never blocks the host's event loop and a link or FIFO swapped in
 * after the `lstat` cannot be followed. Windows has no `O_NOFOLLOW`: there the `lstat` and the descriptor must name the
 * same file (inode and device), as `storage`'s `openRegularFile`. No copy-on-write (a clone works by path, which is
 * what this refuses to trust).
 */
export async function stageInput(
  source: string,
  folder: string,
  options: StageOptions = {},
): Promise<{ path: string; size: number }> {
  const notRegular = () => new Error('the input is not a regular file');
  // Before anything is opened: a NaN cap would switch the limit off, and a bad name must not strand an open handle.
  checkOptionalLimit('maxBytes', options.maxBytes);
  const target = resolveInside(folder, options.name ?? STAGED_NAME);
  options.signal?.throwIfAborted();
  const before = await lstat(source, { bigint: true });
  if (!before.isFile()) throw notRegular();
  await options.beforeOpen?.();
  let input: FileHandle;
  try {
    input = await open(source, STAGE_READ_FLAGS);
  } catch (error) {
    // ELOOP: a link swapped in; anything else is the OS's own refusal
    if ((error as NodeJS.ErrnoException).code === 'ELOOP') throw notRegular();
    throw error;
  }
  let output: FileHandle | undefined;
  try {
    const after = await input.stat({ bigint: true });
    if (!after.isFile()) throw notRegular();
    if (before.ino !== 0n && (before.ino !== after.ino || before.dev !== after.dev))
      throw new Error('the input changed while it was staged');
    output = await open(target, 'wx', 0o600);
    const buffer = Buffer.allocUnsafe(STAGE_CHUNK);
    let size = 0;
    for (;;) {
      options.signal?.throwIfAborted();
      const { bytesRead } = await input.read(buffer, 0, STAGE_CHUNK, size);
      if (bytesRead === 0) break;
      size += bytesRead;
      if (options.maxBytes !== undefined && size > options.maxBytes)
        throw new Error('the input is larger than its limit');
      await output.write(buffer, 0, bytesRead);
    }
    await output.close();
    output = undefined;
    return { path: target, size };
  } catch (error) {
    if (output) {
      await output.close().catch(() => {});
      await rm(target, { force: true }).catch(() => {});
    }
    throw error;
  } finally {
    await input.close().catch(() => {});
  }
}

/** Runs `fn` with a private folder and removes it after, whether `fn` returns or throws. */
export async function withWorkDir<T>(
  fn: (dir: string) => Promise<T> | T,
  root?: string,
): Promise<T> {
  const dir = makeWorkDir(root);
  try {
    return await fn(dir);
  } finally {
    removeWorkDir(dir);
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface SweepOptions {
  /** A folder whose host is still alive is kept unless it is older than this (a reused pid); default 6 hours. */
  maxAgeMs?: number;
  now?: number;
  alive?: (pid: number) => boolean;
}

/**
 * Removes the folders of hosts that are gone (and of any host after `maxAgeMs`), by name only: nothing else in the
 * root is touched, a link is never followed (`lstat`, and `rm` does not follow either), and on POSIX a folder that
 * belongs to another user is left alone. Returns what it removed.
 */
export function sweepWorkDirs(root: string, options: SweepOptions = {}): string[] {
  const now = options.now ?? Date.now();
  const maxAge = options.maxAgeMs ?? 6 * 3600_000;
  const alive = options.alive ?? isAlive;
  const removed: string[] = [];
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return removed;
  }
  for (const name of names) {
    const match = new RegExp(`^${WORKDIR_PREFIX}(\\d+)-[A-Za-z0-9]+$`).exec(name);
    if (!match) continue;
    const full = path.join(root, name);
    const stat = lstatSync(full, { throwIfNoEntry: false });
    if (!stat?.isDirectory()) continue;
    if (process.platform !== 'win32' && stat.uid !== process.getuid?.()) continue;
    const owner = Number(match[1]);
    const stale = !alive(owner) || now - stat.mtimeMs > maxAge;
    if (!stale || owner === process.pid) continue;
    removeWorkDir(full);
    removed.push(full);
  }
  return removed;
}
