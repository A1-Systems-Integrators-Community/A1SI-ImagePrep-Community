// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The API the other packages call: `runWorker` for one request in a fresh worker, `createRunIn` for the contract's
 * `RunIn` (kind, payload, limits), and `probeFile`, the header probe plus the pre-admission checks every upload and
 * every job input goes through before a decoder sees a byte.
 */
import { lstatSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunIn, RunLimits, WorkerKind } from '@imageprep/contract';
import {
  admitDimensions,
  admitFileSize,
  DEFAULT_IMAGE_LIMITS,
  Refusal,
  type ImageLimits,
} from './admit.js';
import { awake } from './awake.js';
import { ProcError, spawnWorker, type WorkerOptions } from './host.js';
import { checkLimit } from './limits.js';
import type { HeaderInfo } from './probe.js';
import { makeSafeWorkDir, removeWorkDir, resolveInside, stageInput } from './workdir.js';

export interface RunWorkerOptions<P = unknown> extends Omit<
  WorkerOptions,
  'budgetMs' | 'rssCapBytes'
> {
  payload: P;
  /** The hard wall clock: the worker ends itself at this, the host kills it `graceMs` later. */
  deadlineMs: number;
  /** The worker's resident-memory cap (its own watchdog). */
  memoryBytes: number;
  onProgress?: (value: unknown) => void;
  /**
   * Aborting asks the worker to cancel, and kills it if it has not ended `cancelGraceMs` later; that kill reads `aborted`,
   * never `deadline`: why the call was aborted (a cancel, a quit, a time limit) is the signal's reason.
   */
  signal?: AbortSignal;
  cancelGraceMs?: number;
}

/** One request in a fresh worker; the worker is always closed, and its folder removed, when this settles. */
export async function runWorker<R = unknown, P = unknown>(
  options: RunWorkerOptions<P>,
): Promise<R> {
  const { payload, deadlineMs, memoryBytes, onProgress, signal, cancelGraceMs, ...rest } = options;
  // Before anything starts: an aborted call spawns nothing, and a cap that is NaN or missing would switch the watchdog off.
  if (signal?.aborted) throw new ProcError('aborted', 'the call was aborted before it started');
  const worker = spawnWorker({ ...rest, budgetMs: deadlineMs, rssCapBytes: memoryBytes });
  let killer: NodeJS.Timeout | undefined;
  let killedByAbort = false;
  const onAbort = () => {
    worker.cancel();
    killer = setTimeout(() => {
      killedByAbort = true;
      worker.kill();
    }, cancelGraceMs ?? 3000);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    return await worker.call<R>(payload, onProgress);
  } catch (error) {
    if (killedByAbort && error instanceof ProcError && error.kind === 'deadline')
      throw new ProcError('aborted', 'the call was aborted and its worker did not stop in time');
    // the worker's own answer to a cancel: one that came before its watchdog ran (`serveWorker`), or a handler's
    if (
      signal?.aborted &&
      error instanceof ProcError &&
      error.kind === 'failed' &&
      error.code === 'cancelled'
    )
      throw new ProcError('aborted', 'the call was aborted and its worker stopped');
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    clearTimeout(killer);
    await worker.close();
  }
}

export interface RunInConfig {
  /** The bundled worker entry of each kind that is built. */
  entries: Partial<Record<WorkerKind, string>>;
  node?: string;
  tempRoot?: string;
  /** Read-only paths a kind needs (the natives' `node_modules`, a models folder). */
  readPaths?: Partial<Record<WorkerKind, readonly string[]>>;
  /**
   * `pixels`' `fontconfigXml`: every `pipeline` worker (the one that draws the watermark) starts with
   * `FONTCONFIG_FILE` naming it, so the text renders the same on every OS. procs cannot import `pixels`; the sidecar
   * passes it.
   */
  fontconfigXml?: (cacheDir: string) => string;
}

/**
 * The contract's `RunIn`: the profile is the kind's. A kind with no entry yet is refused, not run unconfined.
 *
 * `limits.inputs` are put in the worker's private folder before it starts (a host file through `stageInput`: one
 * descriptor, a regular file only; bytes written as given), so a worker reads only its own folder and never a library
 * path. `limits.collect` runs after a successful answer and before the folder is removed, with `resolveInside` for
 * the names the worker wrote. The folder is removed however the call ends.
 */
export function createRunIn(config: RunInConfig): RunIn {
  return async <P, R>(kind: WorkerKind, payload: P, limits: RunLimits): Promise<R> => {
    const entry = config.entries[kind];
    if (!entry) throw new Error(`no worker is registered for kind ${kind}`);
    if (limits.signal?.aborted)
      throw new ProcError('aborted', 'the call was aborted before it started');
    checkLimit('deadlineMs', limits.deadlineMs);
    // Staging copies the whole input (up to the file limit) before the worker starts: it counts against the call's
    // deadline and stops on its cancel, as the worker does.
    const late = new AbortController();
    const staging = AbortSignal.any(
      [late.signal, limits.signal].filter((s): s is AbortSignal => s !== undefined),
    );
    const clock = awake.after(limits.deadlineMs, () => late.abort());
    const folder = makeSafeWorkDir(config.tempRoot);
    try {
      try {
        for (const input of limits.inputs ?? []) {
          if (input.source !== undefined) {
            await stageInput(input.source, folder, {
              name: input.name,
              maxBytes: input.maxBytes,
              signal: staging,
            });
          } else {
            staging.throwIfAborted();
            await writeFile(resolveInside(folder, input.name), input.data ?? new Uint8Array(), {
              flag: 'wx',
              mode: 0o600,
            });
          }
        }
      } catch (error) {
        if (staging.aborted) {
          throw limits.signal?.aborted
            ? new ProcError('aborted', 'the call was aborted while its input was staged')
            : new ProcError('deadline', 'the deadline passed while its input was staged');
        }
        throw error;
      } finally {
        clock.clear();
      }
      const result = await runWorker<R, P>({
        entry,
        node: config.node,
        folder,
        profile: kind,
        readPaths: config.readPaths?.[kind],
        fontconfigXml: kind === 'pipeline' ? config.fontconfigXml : undefined,
        payload,
        // with a start limit of its own the budget runs from `ready`, so staging is not taken from it
        deadlineMs:
          limits.startTimeoutMs === undefined ? Math.max(1, clock.left()) : limits.deadlineMs,
        startTimeoutMs: limits.startTimeoutMs,
        memoryBytes: limits.memoryBytes,
        signal: limits.signal,
        onProgress: limits.onProgress
          ? (value) => {
              // Only a number in 0..1 is a fraction; anything else a worker sends as progress is dropped.
              if (typeof value === 'number' && value >= 0 && value <= 1) limits.onProgress?.(value);
            }
          : undefined,
      });
      await limits.collect?.((name) => resolveInside(folder, name));
      return result;
    } finally {
      removeWorkDir(folder);
    }
  };
}

/** Where a built-in worker's bundle is, beside the sidecar bundle (`dist/workers/procs-<name>.mjs`). */
export function builtinWorkerEntry(name: 'parse', distDir?: string): string {
  const dir = distDir ?? path.dirname(fileURLToPath(import.meta.url));
  return path.join(dir, 'workers', `procs-${name}.mjs`);
}

export interface ProbeOptions {
  limits?: ImageLimits;
  entry: string;
  node?: string;
  tempRoot?: string;
  deadlineMs?: number;
}

/**
 * The pre-admission for one file, before any decode: its size, then a copy of it in a private folder (a regular file
 * only: no link, FIFO or device) that a `parse` worker with NO read grant beyond that folder reads by offsets for its
 * format and claimed dimensions, then the dimension and pixel limits. Throws `Refusal` with the contract's codes;
 * `unreadable_image` when the file cannot be staged or its header cannot be read. Decode the staged copy too if you
 * keep the folder (`stageInput`): then a swap of the original between probe and decode cannot matter.
 */
export async function probeFile(file: string, options: ProbeOptions): Promise<HeaderInfo> {
  const limits = options.limits ?? DEFAULT_IMAGE_LIMITS;
  const unreadable = () => new Refusal('unreadable_image', 'The image header cannot be read.');
  let size: number;
  try {
    const stat = lstatSync(file);
    if (!stat.isFile()) throw unreadable();
    size = stat.size;
  } catch (error) {
    throw error instanceof Refusal ? error : unreadable();
  }
  admitFileSize(size, limits.maxFileBytes);
  const folder = makeSafeWorkDir(options.tempRoot);
  let info: HeaderInfo;
  try {
    let staged: { path: string; size: number };
    try {
      staged = await stageInput(file, folder, { maxBytes: limits.maxFileBytes });
    } catch {
      throw unreadable();
    }
    admitFileSize(staged.size, limits.maxFileBytes);
    info = await runWorker<HeaderInfo>({
      entry: options.entry,
      node: options.node,
      profile: 'parse',
      folder,
      payload: { op: 'probe', path: staged.path },
      deadlineMs: options.deadlineMs ?? 5000,
      memoryBytes: 256 * 2 ** 20,
    });
  } catch (error) {
    if ((error as { code?: string }).code === 'unreadable_image') throw unreadable();
    throw error;
  } finally {
    removeWorkDir(folder);
  }
  admitDimensions(info.width, info.height, limits);
  return info;
}
