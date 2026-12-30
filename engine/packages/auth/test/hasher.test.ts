// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The Argon2id hasher in its worker thread: the hash call does not block the event loop, hashes run one
// at a time, and a worker that dies or throws fails the call, not the process.
import { afterEach, describe, expect, it } from 'vitest';
import { HttpError } from '@imageprep/contract';
import { argon2idHasher, type PasswordHasher } from '../src/index.js';
import { handle } from '../src/worker/argon2.js';
import { limit } from '../../../test/machine.mjs';

const SMALL = { memoryKiB: 8, iterations: 1, parallelism: 1 };
const echo = new URL('./fixtures/echo-worker.ts', import.meta.url);
const open: PasswordHasher[] = [];
const hasher = (...args: Parameters<typeof argon2idHasher>) => {
  const h = argon2idHasher(...args);
  open.push(h);
  return h;
};
afterEach(async () => {
  for (const h of open.splice(0)) await h.close?.();
});

describe('the worker thread', () => {
  it('does not block the event loop for the length of a hash', async () => {
    // The real profile: 64 MiB, t=3. While the hash is pending, the event loop must keep turning: count the turns
    // (setImmediate callbacks) that ran before the hash settled. Counts, not milliseconds: a loop blocked for the
    // whole hash turns zero times (the promise is settled before the first turn), a free one turns every time.
    const h = hasher();
    await h.hash('warm up the wasm'); // the first call compiles the module
    let settled = false;
    const pending = h.hash('correct horse battery').finally(() => (settled = true));
    let turnsWhilePending = 0;
    for (let i = 0; i < 20 && !settled; i++) {
      await new Promise((resolve) => setImmediate(resolve));
      if (!settled) turnsWhilePending++;
    }
    const hash = await pending;
    expect(turnsWhilePending).toBeGreaterThanOrEqual(20); // the hash outlasted 20 turns, all of them free
    expect(await h.verify(hash, 'correct horse battery')).toBe(true);
  });

  it('hashes one at a time and answers every call', async () => {
    const h = hasher(SMALL);
    const hashes = await Promise.all(['a', 'b', 'c', 'd'].map((s) => h.hash(s)));
    expect(new Set(hashes).size).toBe(4);
    const checks = await Promise.all(hashes.map((x, i) => h.verify(x, 'abcd'[i]!)));
    expect(checks).toEqual([true, true, true, true]);
  });

  it('never has two calls in the worker at once (the memory of one hash, however many arrive)', async () => {
    const h = hasher(SMALL, { entry: echo });
    const seen = await Promise.all([1, 2, 3, 4].map(() => h.hash('slow')));
    // The fixture records the most calls it ever had running together: with the queue in the host, one.
    expect(seen).toEqual(Array(4).fill('$argon2id$echo$most=1'));
  });

  it('is closed for good by close(): a call after it fails, and a call still waiting does not restart a worker', async () => {
    const h = hasher(SMALL, { entry: echo });
    const first = h.hash('slow');
    const second = h.hash('slow');
    const third = h.hash('slow');
    await h.close!();
    await expect(first).rejects.toThrow(/ended|closed/);
    await expect(second).rejects.toThrow('argon2 hasher: closed');
    await expect(third).rejects.toThrow('argon2 hasher: closed');
    await expect(h.hash('tid')).rejects.toThrow('argon2 hasher: closed');
    await h.close!(); // twice is fine
  });

  it('refuses a call beyond the queue depth with a 503, and answers the rest', async () => {
    const h = hasher(SMALL, { entry: echo, maxPending: 3 });
    const calls = [1, 2, 3, 4, 5].map((i) =>
      h.hash(i === 1 ? 'slow' : `n${i}`).then(
        (v) => v,
        (e: unknown) => e,
      ),
    );
    const results = await Promise.all(calls);
    const refused = results.filter((r) => r instanceof HttpError);
    expect(refused).toHaveLength(2);
    expect(refused[0]).toMatchObject({ status: 503, code: null, headers: { 'Retry-After': '1' } });
    expect(results.filter((r) => typeof r === 'string')).toHaveLength(3);
    // The queue drains: the next call is answered.
    expect(await h.hash('after')).toBe('$argon2id$echo$after');
  });

  it('ends a worker that does not answer in time, fails the call, and starts a clean one', async () => {
    // The second one has to start a thread and answer in that time too
    const h = hasher(SMALL, { entry: echo, timeoutMs: limit(1000) });
    await expect(h.hash('hang')).rejects.toThrow('argon2 worker: timeout');
    expect(await h.hash('after')).toBe('$argon2id$echo$after');
  });

  it('ends an idle worker, and the next call starts another', async () => {
    const h = hasher(SMALL, { entry: echo, idleMs: 60 });
    const first = await h.hash('tid');
    expect(await h.hash('tid')).toBe(first); // busy again before the idle time: the same thread
    await new Promise((r) => setTimeout(r, 250));
    const second = await h.hash('tid');
    expect(second).not.toBe(first);
  });

  it('refuses a hash that is not Argon2id without asking the worker', async () => {
    const h = hasher(SMALL, { entry: echo });
    expect(await h.verify('!unusable', 'x')).toBe(false);
    expect(await h.verify('', 'x')).toBe(false);
  });

  it('does not let a stray answer or a failed call stop the next one', async () => {
    const h = hasher(SMALL, { entry: echo });
    expect(await h.hash('fine')).toBe('$argon2id$echo$fine');
    await expect(h.hash('fail')).rejects.toThrow('argon2 worker: RangeError');
    expect(await h.verify('$argon2id$x', 'fine')).toBe(true);
  });

  it('fails the call when the worker dies, and the next call starts a new one', async () => {
    const h = hasher(SMALL, { entry: echo });
    await expect(h.hash('crash')).rejects.toThrow('argon2 worker: ended');
    expect(await h.hash('after')).toBe('$argon2id$echo$after');
  });

  it('fails the call when the worker throws', async () => {
    const h = hasher(SMALL, { entry: echo });
    await expect(h.hash('throw')).rejects.toThrow(/argon2 worker: /);
    expect(await h.hash('after')).toBe('$argon2id$echo$after');
  });
});

describe('the handler', () => {
  it('hashes, verifies, and says "no" to a hash it cannot read', async () => {
    const made = await handle({ id: 1, op: 'hash', secret: 'pass phrase', ...SMALL });
    expect(made).toMatchObject({ id: 1 });
    const hash = (made as { value: string }).value;
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=8,t=1,p=1\$/);
    expect(await handle({ id: 2, op: 'verify', hash, secret: 'pass phrase' })).toEqual({
      id: 2,
      value: true,
    });
    expect(await handle({ id: 3, op: 'verify', hash, secret: 'other' })).toEqual({
      id: 3,
      value: false,
    });
    expect(await handle({ id: 4, op: 'verify', hash: '$argon2id$junk', secret: 'x' })).toEqual({
      id: 4,
      value: false,
    });
  });

  it('names a failure by its class and never quotes the secret', async () => {
    const reply = await handle({
      id: 5,
      op: 'hash',
      secret: 'hunter2 hunter2',
      memoryKiB: 1,
      iterations: 0,
      parallelism: 0,
    });
    expect(reply).toEqual({ id: 5, error: expect.any(String) });
    expect(JSON.stringify(reply)).not.toContain('hunter2');
  });
});
