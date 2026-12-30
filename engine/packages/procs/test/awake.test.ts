// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A limit on work counts the time the computer was awake.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { awake, awakeClock } from '../src/index.js';

afterEach(() => void vi.useRealTimers());

describe('the clock of time awake', () => {
  it('goes on with the time, but for a sleep, which counts as a moment', () => {
    let at = 1000;
    const { now } = awakeClock(() => at);
    expect(now()).toBe(0);
    at += 900;
    expect(now()).toBe(900);
    at += 3_600_000; // an hour asleep
    expect(now()).toBe(900 + 6000);
    at += 5000; // a machine under load is no sleeper
    expect(now()).toBe(11_900);
    at -= 50; // never backwards
    expect(now()).toBe(11_900);
  });

  it('ends a limit after that much work, however long a sleep came between', async () => {
    vi.useFakeTimers();
    let slept = 0;
    const clock = awakeClock(() => Date.now() + slept);
    const done = vi.fn();
    const limit = clock.after(20_000, done);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(limit.left()).toBe(10_000);
    slept = 3_600_000;
    await vi.advanceTimersByTimeAsync(3000);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3000);
    expect(done).toHaveBeenCalledTimes(1);
    expect(limit.left()).toBe(0);
  });

  it('calls nothing once it is cleared', async () => {
    vi.useFakeTimers();
    const done = vi.fn();
    const limit = awakeClock(() => Date.now()).after(5000, done);
    await vi.advanceTimersByTimeAsync(2000);
    limit.clear();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(done).not.toHaveBeenCalled();
  });

  it('runs on the real clock', async () => {
    const from = awake.now();
    await new Promise<void>((resolve) => void awake.after(30, resolve));
    expect(awake.now()).toBeGreaterThanOrEqual(from + 30);
  });
});

describe('the worker’s own watchdog', () => {
  it.skipIf(process.platform === 'win32')(
    'holds nothing against a worker that stood still, and its budget still ends it',
    async () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'awake-'));
      const script = path.join(dir, 'w.mjs');
      const source = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src/watchdog.ts');
      await build({
        stdin: {
          contents: `import { startWatchdog } from ${JSON.stringify(source)};
            setInterval(() => {}, 1000);
            await startWatchdog({ budgetMs: 1200, rssCapBytes: 1e12, parentPid: process.ppid, nonce: 'n', pollMs: 50, mostMs: 200 }).online;
            console.log('up');`,
          resolveDir: dir,
          loader: 'ts',
        },
        outfile: script,
        bundle: true,
        platform: 'node',
        format: 'esm',
        logLevel: 'silent',
      });
      const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'pipe'] });
      let said = '';
      child.stderr.on('data', (chunk: Buffer) => (said += chunk.toString()));
      const ended = new Promise<number>((resolve) => child.on('exit', () => resolve(Date.now())));
      await new Promise((resolve) => child.stdout.once('data', resolve));
      // Its thread is up, and has read the clock a few times by then
      await new Promise((resolve) => setTimeout(resolve, 300));
      child.kill('SIGSTOP'); // as a sleep does
      await new Promise((resolve) => setTimeout(resolve, 2500));
      const woke = Date.now();
      child.kill('SIGCONT');
      // By the clock it is far past its budget; by its work it has hardly begun
      expect((await ended) - woke).toBeGreaterThan(600);
      expect(said).toContain('budget');
      rmSync(dir, { recursive: true, force: true });
    },
  );
});
