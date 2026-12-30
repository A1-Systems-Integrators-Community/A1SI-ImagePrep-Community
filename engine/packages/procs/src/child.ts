// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The worker side: `serveWorker(handler)` is what a worker entry (`packages/<name>/src/worker/*.ts`) calls. It speaks
 * the JSON-lines protocol on fd 3, starts the self-watchdog when the host's `init` arrives, and exits when
 * the host's pipe ends. Stdout and stderr are diagnostics only, which the host reads as untrusted text.
 */
import { Socket } from 'node:net';
import type { Readable, Writable } from 'node:stream';
import { decode, encode, LineReader, ProtocolError, type HostMessage } from './protocol.js';
import { killOwnTree, startWatchdog, type Watchdog, type WatchdogOptions } from './watchdog.js';

export interface WorkerContext {
  signal: AbortSignal;
  /**
   * Tells the host. Resolves once the line has left: a handler that then holds the thread waits for it, or on Windows, where
   * a pipe takes a line in a later turn of the event loop, the host hears nothing until the thread is free again.
   */
  progress(value: unknown): void | Promise<void>;
  log(line: string): void;
}

export type WorkerHandler = (payload: unknown, context: WorkerContext) => unknown;

export interface ChildIo {
  stdin: Readable;
  stdout: Writable;
  stderr: Writable;
  exit: (code: number) => void;
  parentPid: number;
  watchdog: (options: WatchdogOptions) => Watchdog;
  /** Gives back the right to start threads; throws when it could not. */
  dropThreads: () => void;
}

/** The protocol's file descriptor: stdout and stderr carry only what a library prints, never a protocol line. */
export const CHANNEL_FD = 3;

/**
 * A thread can be started without this process's limits (`execArgv: []`, by Node's design), so a worker that needs none
 * of its own gives the right back. The watchdog's thread, already running, stays.
 */
export function dropThreads(
  permission:
    { has(scope: string): boolean; drop?(scope: string): void } | undefined = process.permission,
): void {
  permission?.drop?.('worker');
  if (permission?.has('worker')) throw new Error('the right to start threads was not given back');
}

export function processIo(): ChildIo {
  // Whatever a handler or a library prints goes to stderr; the protocol is on fd 3 only (a forged line needs the fd).
  console.log = console.info = console.debug = console.error;
  const channel = new Socket({ fd: CHANNEL_FD, readable: true, writable: true });
  return {
    stdin: channel,
    stdout: channel,
    stderr: process.stderr,
    // The group goes with it: a worker that started a child must not leave it behind.
    exit: (code) =>
      code === 0 ? process.exit(0) : killOwnTree(process.permission?.has('child') ?? true),
    parentPid: process.ppid,
    watchdog: startWatchdog,
    dropThreads,
  };
}

export function serveWorker(handler: WorkerHandler, io: ChildIo = processIo()): void {
  const pending = new Map<number, AbortController>();
  const send = (message: Parameters<typeof encode>[0]) => {
    io.stdout.write(encode(message));
  };
  const log = (line: string) => void io.stderr.write(`${line}\n`);
  // The host going away (pipe EOF) ends the worker at once; the watchdog thread covers a blocked main thread.
  const gone = () => io.exit(1);
  io.stdin.on('end', gone);
  io.stdin.on('close', gone);
  io.stdout.on('error', gone);

  /** Requests that came before the watchdog ran: held, then run in order once it does. */
  let held: Extract<HostMessage, { type: 'request' }>[] | null = [];
  let starting = false;
  const run = (message: Extract<HostMessage, { type: 'request' }>) => {
    const { id, payload } = message;
    const controller = pending.get(id) ?? new AbortController();
    if (controller.signal.aborted) {
      // Cancelled while it waited for the watchdog: never started.
      pending.delete(id);
      send({ type: 'error', id, message: 'cancelled before it started', code: 'cancelled' });
      return;
    }
    pending.set(id, controller);
    const context: WorkerContext = {
      signal: controller.signal,
      progress: (value) =>
        new Promise((resolve) => {
          io.stdout.write(encode({ type: 'progress', id, value }), () => resolve());
        }),
      log,
    };
    // Run synchronously, so a cancel on the next line finds the handler's abort listener in place.
    new Promise((resolve) => resolve(handler(payload, context)))
      .then(
        (value) => {
          try {
            send({ type: 'result', id, value });
          } catch {
            // over the line limit: bytes belong in files. Said as a coded error, not an unhandled rejection.
            send({
              type: 'error',
              id,
              message: 'the result is too large',
              code: 'result_too_large',
            });
          }
        },
        (error: unknown) => {
          const { message, code } = (error ?? {}) as { message?: string; code?: unknown };
          send({
            type: 'error',
            id,
            message: message ?? 'failed',
            ...(typeof code === 'string' ? { code } : {}),
          });
        },
      )
      .finally(() => pending.delete(id));
  };

  const reader = new LineReader((line) => {
    const message = decode<HostMessage>(line);
    if (message.type === 'init') {
      // One watchdog: a second init is ignored.
      if (starting) return;
      starting = true;
      const dog = io.watchdog({
        budgetMs: message.budgetMs,
        rssCapBytes: message.rssCapBytes,
        parentPid: io.parentPid,
        nonce: message.nonce,
        tree: message.tree === true,
      });
      // Nothing untrusted runs until the watchdog does; a thread that cannot start ends the worker (fail closed).
      dog.online.then(
        () => {
          if (message.threads !== true) {
            try {
              io.dropThreads();
            } catch (error) {
              log(`worker: ${(error as Error).message}`);
              return io.exit(1);
            }
          }
          send({ type: 'ready' });
          const queue = held ?? [];
          held = null;
          for (const request of queue) run(request);
        },
        () => {
          log('worker: the watchdog could not start');
          io.exit(1);
        },
      );
    } else if (message.type === 'cancel') {
      pending.get(message.id)?.abort();
    } else if (held !== null) {
      // Before the watchdog: held, with its controller in place so a cancel that follows still counts.
      pending.set(message.id, new AbortController());
      held.push(message);
    } else {
      run(message);
    }
  });
  io.stdin.setEncoding('utf8');
  io.stdin.on('data', (chunk: string) => {
    try {
      reader.push(chunk);
    } catch (error) {
      log(`worker: ${error instanceof ProtocolError ? error.message : 'protocol failure'}`);
      io.exit(1);
    }
  });
}
