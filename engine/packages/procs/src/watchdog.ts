// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The self-watchdog: a `worker_threads` timer inside the worker process that samples the process's own RSS every
 * 100 ms and ends the process (SIGKILL on itself, which is `TerminateProcess` on Windows) on the time budget, the memory
 * cap, or the host's disappearance. It runs while the main thread is stuck in a synchronous WASM or native call, and
 * works on macOS, where rlimits were refused. The reason goes to stderr first so the host can name it.
 *
 * The thread's code is a string (an `eval` worker) so it needs no file of its own in the esbuild bundle.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { Worker } from 'node:worker_threads';

export const WATCHDOG_PREFIX = 'procs-watchdog: ';

export interface WatchdogOptions {
  budgetMs: number;
  rssCapBytes: number;
  /** The host's pid: the process is ended when it no longer exists or is no longer this process's parent. */
  parentPid: number;
  /** Known to the host and this thread only: the host believes a watchdog line only with it. */
  nonce: string;
  /** The worker may have children: end the whole tree, with `taskkill /T /F` on Windows. */
  tree?: boolean;
  pollMs?: number;
  /** What a step of the clock counts for at most: a longer one was a computer asleep (`awake.ts`). */
  mostMs?: number;
}

/**
 * Ends this process and what it started. The host starts every worker as a process group leader on POSIX, so
 * `kill(-pid)` takes the group (a worker and whatever it started that stayed in the group); a process that
 * is not a leader has no such group (ESRCH) and only dies itself. Windows has no groups here: `taskkill /T /F` ends the
 * tree, which needs the child-process permission; the Job Object that
 * would also cover a worker killed from outside would be a further hardening.
 */
const KILL_OWN_TREE_SOURCE = `
  if (process.platform === 'win32') {
    if (${'w.tree'}) {
      try { require('node:child_process').spawnSync(require('node:path').join(process.env.SYSTEMROOT || 'C:\\\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(process.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 }); } catch {}
    }
  } else {
    try { process.kill(-process.pid, 'SIGKILL'); } catch {}
  }
  process.kill(process.pid, 'SIGKILL');`;

const SOURCE = `
const { workerData: w } = require('node:worker_threads');
const fs = require('node:fs');
let last = performance.now();
let ran = 0;
function end(reason) {
  try { fs.writeSync(2, ${JSON.stringify(WATCHDOG_PREFIX)} + w.nonce + ' ' + reason + '\\n'); } catch {}
  ${KILL_OWN_TREE_SOURCE}
}
setInterval(() => {
  // Time awake, as awake.ts counts it: a computer that slept had this process at a standstill
  const now = performance.now();
  ran += Math.min(now - last, w.mostMs);
  last = now;
  if (ran > w.budgetMs) end('budget');
  if (process.memoryUsage.rss() > w.rssCapBytes) end('memory');
  let alive = true;
  try { process.kill(w.parentPid, 0); } catch (error) { alive = error.code === 'EPERM'; }
  // On POSIX a dead parent also reparents this process (to init or a subreaper).
  if (!alive || (process.platform !== 'win32' && process.ppid !== w.parentPid)) end('parent');
}, w.pollMs);
`;

/** The main thread's version of the same: the worker is leaving (the host is gone) and takes its children with it. */
export function killOwnTree(
  tree: boolean,
  deps: {
    kill?: typeof process.kill;
    platform?: NodeJS.Platform;
    run?: typeof spawnSync;
    exit?: (code: number) => never;
  } = {},
): never {
  const kill = deps.kill ?? process.kill.bind(process);
  const run = deps.run ?? spawnSync;
  if ((deps.platform ?? process.platform) === 'win32') {
    if (tree) {
      run(
        path.join(process.env.SYSTEMROOT ?? 'C:\\Windows', 'System32', 'taskkill.exe'),
        ['/pid', String(process.pid), '/T', '/F'],
        {
          stdio: 'ignore',
          windowsHide: true,
          timeout: 5000,
        },
      );
    }
  } else {
    try {
      kill(-process.pid, 'SIGKILL');
    } catch {
      // not a group leader
    }
  }
  kill(process.pid, 'SIGKILL');
  return (deps.exit ?? process.exit)(1);
}

export interface Watchdog {
  stop(): void;
  /**
   * Settles when the thread runs its checks (rejects if it cannot start). No request may run before: a handler that
   * blocks the main thread at once would otherwise be unwatched for as long as the thread takes to start.
   */
  online: Promise<void>;
}

export interface WatchdogDeps {
  /** What happens when the thread dies after it came online (default: the process ends, tree and all). */
  lost?: () => void;
  /** For tests: the thread, to end it from outside. */
  onThread?: (thread: Worker) => void;
}

export function startWatchdog(options: WatchdogOptions, deps: WatchdogDeps = {}): Watchdog {
  const thread = new Worker(SOURCE, {
    eval: true,
    workerData: { pollMs: 100, mostMs: 6000, ...options },
  });
  deps.onThread?.(thread);
  let up = false;
  let stopped = false;
  // A normal exit ends the thread too: that is not a lost watchdog.
  const exiting = () => {
    stopped = true;
  };
  process.once('exit', exiting);
  const online = new Promise<void>((resolve, reject) => {
    thread.once('online', () => {
      up = true;
      resolve();
    });
    thread.once('error', reject);
    thread.once('exit', () => reject(new Error('the watchdog thread ended')));
  });
  // Settled either way here; the caller decides what a failure before `online` means.
  online.catch(() => {});
  // After `online`, a thread that dies leaves the worker with no budget or memory cap: fail closed.
  thread.once('exit', () => {
    if (!up || stopped) return;
    (
      deps.lost ??
      (() => {
        process.stderr.write('procs: the watchdog thread ended; ending the worker\n');
        killOwnTree(options.tree === true);
      })
    )();
  });
  // It must not keep an otherwise finished process alive.
  thread.unref();
  return {
    stop: () => {
      stopped = true;
      process.removeListener('exit', exiting);
      void thread.terminate();
    },
    online,
  };
}
