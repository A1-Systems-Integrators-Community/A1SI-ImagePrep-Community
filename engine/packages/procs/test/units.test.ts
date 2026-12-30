// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { PassThrough, Writable } from 'node:stream';
import type { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { dropThreads, serveWorker, type WorkerHandler } from '../src/child.js';
import { killTree } from '../src/index.js';
import { decode, encode, LineReader, MAX_LINE_BYTES, ProtocolError } from '../src/protocol.js';
import { startWatchdog } from '../src/watchdog.js';
import { limit } from '../../../test/machine.mjs';

describe('protocol', () => {
  it('round-trips and splits lines across chunks', () => {
    const lines: string[] = [];
    const reader = new LineReader((line) => lines.push(line));
    const text = encode({ type: 'request', id: 1, payload: { a: 1 } });
    reader.push(text.slice(0, 5));
    reader.push(`${text.slice(5)}${encode({ type: 'cancel', id: 1 })}`);
    expect(lines.map((line) => decode(line))).toEqual([
      { type: 'request', id: 1, payload: { a: 1 } },
      { type: 'cancel', id: 1 },
    ]);
  });

  it('refuses long lines, bad JSON and untyped messages', () => {
    expect(() => encode({ type: 'result', id: 1, value: 'x'.repeat(MAX_LINE_BYTES) })).toThrow(
      ProtocolError,
    );
    expect(() => new LineReader(() => {}, 10).push('x'.repeat(11))).toThrow(ProtocolError);
    expect(() => new LineReader(() => {}, 10).push(`${'x'.repeat(11)}\n`)).toThrow(ProtocolError);
    expect(() => decode('{')).toThrow(ProtocolError);
    expect(() => decode('[]')).toThrow(ProtocolError);
    expect(() => decode('{"id":1}')).toThrow(ProtocolError);
  });
});

function childIo(online: Promise<void> = Promise.resolve()) {
  const stdin = new PassThrough();
  const written: string[] = [];
  const errors: string[] = [];
  const exits: number[] = [];
  const watchdogs: unknown[] = [];
  /** How much was written each time the right to start threads was given back. */
  const drops: number[] = [];
  const sink = (into: string[]) =>
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        into.push(chunk.toString());
        done();
      },
    });
  const io = {
    stdin,
    stdout: sink(written),
    stderr: sink(errors),
    exit: (code: number) => void exits.push(code),
    parentPid: 123,
    watchdog: (options: unknown) => {
      watchdogs.push(options);
      return { stop() {}, online };
    },
    dropThreads: (): void => {
      drops.push(written.length);
    },
  };
  return { io, stdin, written, errors, exits, watchdogs, drops };
}

// Event-loop turns, not milliseconds: everything these tests wait for is in-process (streams and promises), so a fixed
// number of turns settles it however slow or loaded the machine is.
const flush = async () => {
  for (let i = 0; i < 100; i++) await new Promise((resolve) => setImmediate(resolve));
};

describe('serveWorker', () => {
  it('starts the watchdog on init, answers requests and exits when stdin ends', async () => {
    const t = childIo();
    const handler: WorkerHandler = (payload, ctx) => {
      ctx.progress('p');
      ctx.log('hello');
      if (payload === 'boom') throw new Error('bad');
      if (payload === 'abort')
        return new Promise((resolve) => ctx.signal.addEventListener('abort', () => resolve('x')));
      return payload;
    };
    serveWorker(handler, t.io);
    t.stdin.write(`${encode({ type: 'init', budgetMs: 5, rssCapBytes: 6, nonce: 'n' })}`);
    await flush();
    t.stdin.write(
      `${encode({ type: 'request', id: 1, payload: 'ok' })}${encode({ type: 'request', id: 2, payload: 'boom' })}`,
    );
    t.stdin.write(
      `${encode({ type: 'request', id: 3, payload: 'abort' })}${encode({ type: 'cancel', id: 3 })}${encode({ type: 'cancel', id: 99 })}`,
    );
    await flush();
    expect(t.watchdogs).toEqual([
      { budgetMs: 5, rssCapBytes: 6, parentPid: 123, nonce: 'n', tree: false },
    ]);
    const messages = t.written
      .join('')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(messages).toContainEqual({ type: 'ready' });
    expect(messages).toContainEqual({ type: 'result', id: 1, value: 'ok' });
    expect(messages).toContainEqual({ type: 'error', id: 2, message: 'bad' });
    expect(messages).toContainEqual({ type: 'result', id: 3, value: 'x' });
    expect(t.errors.join('')).toContain('hello');
    t.stdin.end();
    await flush();
    expect(t.exits).toContain(1);
  });

  it('lets a handler wait until its progress has left, before it holds the thread', async () => {
    const t = childIo();
    // A channel that takes a line in a later turn of the event loop and one at a time, as a Windows pipe does
    const left: string[] = [];
    const channel = new Writable({
      write: (chunk: Buffer, _encoding, done) =>
        void setImmediate(() => {
          left.push(chunk.toString());
          done();
        }),
    });
    const heard: boolean[] = [];
    serveWorker(
      async (_payload, ctx) => {
        for (const step of [1, 2, 3]) {
          await ctx.progress(step);
          heard.push(left.join('').includes(`"value":${step}`)); // here a step would hold the thread
        }
      },
      { ...t.io, stdout: channel },
    );
    t.stdin.write(encode({ type: 'init', budgetMs: 5, rssCapBytes: 6, nonce: 'n' }));
    t.stdin.write(encode({ type: 'request', id: 1, payload: 1 }));
    await flush();
    expect(heard).toEqual([true, true, true]);
  });

  it('exits on a protocol failure and on a throwing handler without a message', async () => {
    const t = childIo();
    serveWorker(() => Promise.reject(undefined), t.io);
    t.stdin.write(`${encode({ type: 'init', budgetMs: 5, rssCapBytes: 6, nonce: 'n' })}`);
    t.stdin.write(`${encode({ type: 'request', id: 1, payload: 1 })}`);
    await flush();
    expect(t.written.join('')).toContain('"message":"failed"');
    t.stdin.write('not json\n');
    await flush();
    expect(t.exits).toContain(1);
    expect(t.errors.join('')).toContain('worker:');
    const u = childIo();
    serveWorker(() => 1, u.io);
    u.stdin.write(`${'x'.repeat(MAX_LINE_BYTES + 1)}`);
    await flush();
    expect(u.exits).toContain(1);
  });
});

describe('serveWorker and the right to start threads', () => {
  const init = { type: 'init', budgetMs: 5, rssCapBytes: 6, nonce: 'n' } as const;

  it('gives it back before it says it is ready, and keeps it for a kind that has threads of its own', async () => {
    const t = childIo();
    serveWorker(() => 1, t.io);
    t.stdin.write(encode(init));
    await flush();
    expect(t.drops).toEqual([0]);
    expect(t.written.join('')).toContain('ready');
    const pipeline = childIo();
    serveWorker(() => 1, pipeline.io);
    pipeline.stdin.write(encode({ ...init, threads: true }));
    await flush();
    expect(pipeline.drops).toEqual([]);
    expect(pipeline.written.join('')).toContain('ready');
  });

  it('runs nothing when it could not be given back', async () => {
    const t = childIo();
    const ran: unknown[] = [];
    t.io.dropThreads = () => dropThreads({ has: () => true, drop: () => {} });
    serveWorker((payload) => ran.push(payload), t.io);
    t.stdin.write(encode(init) + encode({ type: 'request', id: 1, payload: 'x' }));
    await flush();
    expect(t.exits).toContain(1);
    expect(ran).toEqual([]);
    expect(t.written.join('')).not.toContain('ready');
    expect(t.errors.join('')).toContain('not given back');
    // a Node with no such call at all is the same refusal; a process with no limits has nothing to give back
    expect(() => dropThreads({ has: () => true })).toThrow(/not given back/);
    expect(() => dropThreads(undefined)).not.toThrow();
  });
});

describe('serveWorker waits for its watchdog', () => {
  it('runs nothing before the watchdog thread is up, then the held requests in order; a held one cancelled never runs', async () => {
    let up: () => void = () => {};
    const t = childIo(new Promise<void>((resolve) => (up = resolve)));
    const ran: unknown[] = [];
    serveWorker((payload, ctx) => {
      ran.push(payload);
      return ctx.signal.aborted ? 'aborted' : payload;
    }, t.io);
    t.stdin.write(`${encode({ type: 'request', id: 1, payload: 'early' })}`);
    t.stdin.write(`${encode({ type: 'init', budgetMs: 5, rssCapBytes: 6, nonce: 'n' })}`);
    t.stdin.write(`${encode({ type: 'init', budgetMs: 5, rssCapBytes: 6, nonce: 'n' })}`);
    t.stdin.write(
      `${encode({ type: 'request', id: 2, payload: 'next' })}${encode({ type: 'cancel', id: 2 })}`,
    );
    await flush();
    expect(ran).toEqual([]);
    expect(t.written.join('')).not.toContain('ready');
    expect(t.watchdogs).toHaveLength(1);
    up();
    await flush();
    // the cancelled one never started
    expect(ran).toEqual(['early']);
    const out = t.written.join('');
    expect(out).toContain('"type":"ready"');
    expect(out).toContain('"id":1,"value":"early"');
    expect(out).toContain('"id":2,"message":"cancelled before it started","code":"cancelled"');
    t.stdin.write(`${encode({ type: 'request', id: 3, payload: 'later' })}`);
    await flush();
    expect(ran).toEqual(['early', 'later']);
  });

  it('ends the worker when the watchdog cannot start (fail closed)', async () => {
    const failed = Promise.reject(new Error('no thread'));
    failed.catch(() => {});
    const t = childIo(failed);
    const ran: unknown[] = [];
    serveWorker((payload) => ran.push(payload), t.io);
    t.stdin.write(`${encode({ type: 'init', budgetMs: 5, rssCapBytes: 6, nonce: 'n' })}`);
    t.stdin.write(`${encode({ type: 'request', id: 1, payload: 'x' })}`);
    await flush();
    expect(t.exits).toContain(1);
    expect(ran).toEqual([]);
    expect(t.errors.join('')).toContain('watchdog could not start');
  });
});

describe('watchdog and kill', () => {
  it('starts and stops a thread without ending this process', async () => {
    const dog = startWatchdog({
      budgetMs: limit(60_000),
      rssCapBytes: 2 ** 40,
      parentPid: process.pid,
      nonce: 'test',
      pollMs: 10,
    });
    await dog.online;
    dog.stop();
    await flush();
  });

  it('ends the worker when the watchdog thread dies after it came online, and not after stop()', async () => {
    const options = {
      budgetMs: limit(60_000),
      rssCapBytes: 2 ** 40,
      parentPid: process.pid,
      nonce: 'test',
      pollMs: 10,
    };
    let lost = 0;
    let thread: Worker | undefined;
    const dog = startWatchdog(options, {
      lost: () => void (lost += 1),
      onThread: (t) => (thread = t),
    });
    await dog.online;
    await thread?.terminate();
    await flush();
    expect(lost).toBe(1);
    let lostAfterStop = 0;
    const quiet = startWatchdog(options, { lost: () => void (lostAfterStop += 1) });
    await quiet.online;
    quiet.stop();
    await flush();
    expect(lostAfterStop).toBe(0);
  });

  it('killTree ignores a pid that is gone and uses taskkill on Windows', () => {
    expect(() => killTree(99_999_999)).not.toThrow();
    expect(() => killTree(99_999_999, 'win32')).not.toThrow();
  });
});
