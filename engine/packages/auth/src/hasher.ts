// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Argon2id behind an interface. `hash-wasm` is WASM (no native module per OS and arch); the profile is RFC 9106's
// low-memory one, 64 MiB, t=3, p=4. It runs in one worker thread (`worker/argon2.ts`) so the event loop
// stays free for the 100 to 200 ms a hash takes, and hashes run one at a time so the memory stays at one hash's 64 MiB
// however many requests arrive together (the backoff already bounds guesses).
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { HttpError } from '@imageprep/contract';

export interface PasswordHasher {
  /** An encoded hash (`$argon2id$v=19$m=...`) with a fresh salt. */
  hash(secret: string): Promise<string>;
  /** False for a wrong secret and for a hash it cannot read ("no password" is an empty or unusable hash). */
  verify(hash: string, secret: string): Promise<boolean>;
  /** Ends the worker thread for good: a call after it, or one still waiting, fails. */
  close?(): Promise<void>;
}

export interface Argon2Params {
  memoryKiB: number;
  iterations: number;
  parallelism: number;
}

export const RFC9106_LOW_MEMORY: Argon2Params = {
  memoryKiB: 64 * 1024,
  iterations: 3,
  parallelism: 4,
};

/** The worker's entry: the bundle's `workers/auth-argon2.mjs` beside the sidecar, else the source file (tests). */
function defaultEntry(): URL {
  const bundled = new URL('./workers/auth-argon2.mjs', import.meta.url);
  return existsSync(bundled) ? bundled : new URL('./worker/argon2.ts', import.meta.url);
}

interface Pending {
  /** The worker the call went to: only its death fails it. */
  owner: Worker;
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
}

export interface HasherOptions {
  /** The worker's entry (a test's own). */
  entry?: URL;
  /** A call that has not answered after this long ends the worker and fails (default 30 s: a hash is about 150 ms). */
  timeoutMs?: number;
  /** An idle worker is ended after this long, and started again by the next call (default 60 s). */
  idleMs?: number;
  /** Calls waiting or running at once; one more is refused with a 503 (default 8). Bounds what a flood of
   *  `/local/setup/` or `/local/unlock/` can queue, each holding a password. */
  maxPending?: number;
}

export const HASH_TIMEOUT_MS = 30_000;
export const HASH_IDLE_MS = 60_000;
export const HASH_MAX_PENDING = 8;

export function argon2idHasher(
  params: Argon2Params = RFC9106_LOW_MEMORY,
  options: HasherOptions = {},
): PasswordHasher {
  const {
    timeoutMs = HASH_TIMEOUT_MS,
    idleMs = HASH_IDLE_MS,
    maxPending = HASH_MAX_PENDING,
  } = options;
  let worker: Worker | null = null;
  let closed = false;
  let idleTimer: NodeJS.Timeout | null = null;
  let nextId = 1;
  let inFlight = 0;
  const pending = new Map<number, Pending>();
  // Each job starts after the one before it ended, so two hashes are never in memory together.
  let tail: Promise<unknown> = Promise.resolve();

  function settle(id: number): Pending | undefined {
    const p = pending.get(id);
    if (p) {
      pending.delete(id);
      clearTimeout(p.timer);
    }
    return p;
  }

  function fail(owner: Worker, error: Error): void {
    for (const [id, p] of [...pending]) {
      if (p.owner === owner) settle(id)?.reject(error);
    }
  }

  function stop(target: Worker | null): Promise<number> | undefined {
    if (target === worker) worker = null;
    return target?.terminate();
  }

  function start(): Worker {
    const entry = options.entry ?? defaultEntry();
    const created = new Worker(entry, {
      execArgv: entry.pathname.endsWith('.ts') ? ['--experimental-strip-types'] : [],
      // No environment, no stdin: the worker holds no secret but the one it is hashing.
      env: {},
    });
    created.unref();
    created.on('message', (message: { id: number; value?: unknown; error?: string }) => {
      const p = settle(message.id);
      if (!p) return;
      if (message.error !== undefined) p.reject(new Error(`argon2 worker: ${message.error}`));
      else p.resolve(message.value);
    });
    created.on('error', (error) => {
      if (worker === created) worker = null;
      fail(created, new Error(`argon2 worker: ${error.name}`));
    });
    created.on('exit', () => {
      if (worker === created) worker = null;
      fail(created, new Error('argon2 worker: ended'));
    });
    return created;
  }

  function armIdle(): void {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (inFlight === 0) void stop(worker);
    }, idleMs);
    idleTimer.unref();
  }

  function call(request: Record<string, unknown>): Promise<unknown> {
    if (closed) return Promise.reject(new Error('argon2 hasher: closed'));
    if (inFlight >= maxPending) {
      return Promise.reject(
        new HttpError(
          503,
          null,
          'Too many password checks are waiting. Try again in a moment.',
          {},
          { 'Retry-After': '1' },
        ),
      );
    }
    inFlight++;
    const run = () =>
      new Promise<unknown>((resolve, reject) => {
        // A close while this call waited its turn does not bring the worker back.
        if (closed) return reject(new Error('argon2 hasher: closed'));
        const target = (worker ??= start());
        const id = nextId++;
        const timer = setTimeout(() => {
          // The worker is wedged (or the machine is): end it so the next call starts clean.
          settle(id)?.reject(new Error('argon2 worker: timeout'));
          void stop(target);
        }, timeoutMs);
        pending.set(id, { owner: target, resolve, reject, timer });
        // `unref` lets an idle process exit; a pending hash keeps it alive until it answers.
        target.ref();
        target.postMessage({ id, ...request });
      }).finally(() => {
        inFlight--;
        if (inFlight === 0) {
          worker?.unref();
          armIdle();
        }
      });
    const result = tail.then(run, run);
    tail = result.catch(() => undefined);
    return result;
  }

  return {
    hash: async (secret) =>
      (await call({
        op: 'hash',
        secret,
        memoryKiB: params.memoryKiB,
        iterations: params.iterations,
        parallelism: params.parallelism,
      })) as string,
    async verify(hash, secret) {
      if (!hash.startsWith('$argon2id$')) return false;
      return (await call({ op: 'verify', hash, secret })) as boolean;
    },
    async close() {
      closed = true;
      if (idleTimer) clearTimeout(idleTimer);
      await stop(worker);
    },
  };
}

/** The hash stored for an account with no password: a `!`-prefixed value, which nothing verifies. */
export const UNUSABLE_PASSWORD_PREFIX = '!';
export const unusablePassword = (): string =>
  `${UNUSABLE_PASSWORD_PREFIX}${randomBytes(20).toString('hex')}`;
