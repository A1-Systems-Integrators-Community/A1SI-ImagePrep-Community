// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Per-kind worker profiles: which of Node's permissions a kind of worker gets. The flags are Node 24's permission model
 * (`--permission`). What it gives and what it does not:
 *
 * - **Given:** file reads only from the paths named here (the entry, the private folder, a kind's read paths such as
 *   the natives' `node_modules` or a model folder), writes only in the private folder, no child process, no native
 *   addon, no WASI, no inspector. A symlink cannot be made, and a hard link or rename out of the folder is refused.
 * - **Two ways round it, which Node documents and we close**: a thread started with
 *   `execArgv: []` has none of the limits, so the right to start one is given back once the watchdog's runs
 *   (`child.ts`), and `node:sqlite` opens any path, so the module is switched off. Only `pipeline` keeps both.
 * - **Not given:** the network (connect, DNS and listening all work), signals to the user's other processes, CPU and
 *   memory limits (the watchdog does those), and nothing for a child that is not Node (it runs with the user's own
 *   access). A symlink that is already in a readable or writable folder is followed, so the host never puts one there.
 */
import { realpathSync } from 'node:fs';
import path from 'node:path';

export type ProfileName = 'parse' | 'pipeline' | 'upscale';

export interface Profile {
  /** Native addons (`--allow-addons`): sharp, onnxruntime-node. */
  addons: boolean;
  /** Child processes (`--allow-child-process`). */
  childProcess: boolean;
  /**
   * Threads of its own and `node:sqlite`, each a way round the limits: only `pipeline` (`cv`'s non-local means starts
   * threads, and its bundle holds the database package), whose native code the limits do not hold either.
   */
  unlimited: boolean;
}

export const PROFILES: Record<ProfileName, Profile> = {
  // Header and metadata parsing in JavaScript.
  parse: { addons: false, childProcess: false, unlimited: false },
  // The sharp pipeline: libvips is a native addon.
  pipeline: { addons: true, childProcess: false, unlimited: true },
  // ONNX Runtime is a native addon; its model folder is a read path.
  upscale: { addons: true, childProcess: false, unlimited: false },
};

export interface PermissionOptions {
  profile: Profile;
  entry: string;
  folder: string;
  /** More read-only paths: a models folder, the folder that holds `node_modules`. */
  readPaths?: readonly string[];
}

/** The real path of a folder we made, whatever its characters (a caller that cannot use it says so itself). */
export function plainRealPath(file: string): string {
  const resolved = path.resolve(file);
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/** The real path (`/var` is a link on macOS, and Node's loader resolves links before it checks the permission). */
export function realPath(file: string): string {
  const resolved = path.resolve(file);
  // Node splits the flag's value on commas and treats a trailing `*` as a prefix wildcard: neither can be escaped.
  if (/[,*]/.test(resolved)) throw new Error('a worker path may not contain a comma or a star');
  try {
    return realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/** The `node` arguments that confine a worker. Every worker gets them: there is no unconfined profile. */
export function permissionArgs(options: PermissionOptions): string[] {
  const args = [
    '--permission',
    // The only warning the flags cause names `--allow-worker`, which the watchdog thread needs.
    '--disable-warning=SecurityWarning',
    '--allow-worker',
    `--allow-fs-read=${realPath(options.entry)}`,
    `--allow-fs-read=${realPath(options.folder)}`,
    `--allow-fs-write=${realPath(options.folder)}`,
  ];
  for (const read of options.readPaths ?? []) args.push(`--allow-fs-read=${realPath(read)}`);
  if (options.profile.addons) args.push('--allow-addons');
  if (options.profile.childProcess) args.push('--allow-child-process');
  if (!options.profile.unlimited) args.push('--no-experimental-sqlite');
  return args;
}
