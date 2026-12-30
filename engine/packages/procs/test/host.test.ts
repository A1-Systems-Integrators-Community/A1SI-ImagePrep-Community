// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import type { ChildProcess, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createRunIn,
  killTree,
  ProcError,
  runOnce,
  spawnWorker,
  type WorkerOptions,
} from '../src/index.js';
import { alive, bundles, removeBundles } from './bundle.js';
import { limit } from '../../../test/machine.mjs';

let entry = '';
beforeAll(async () => {
  entry = (await bundles()).worker;
});
afterAll(removeBundles);

const options = (over: Partial<WorkerOptions> = {}): WorkerOptions => ({
  entry,
  budgetMs: limit(20_000),
  rssCapBytes: 4 * 2 ** 30,
  reuse: true,
  ...over,
});

describe('a worker child', () => {
  it('answers a request, reports progress and keeps console output off the protocol', async () => {
    const worker = spawnWorker(options());
    await worker.ready;
    const seen: unknown[] = [];
    expect(await worker.call({ op: 'progress' }, (value) => seen.push(value))).toBe('done');
    expect(seen).toEqual([1, 2]);
    expect(await worker.call({ op: 'echo', value: { a: [1, 'b'] } })).toEqual({ a: [1, 'b'] });
    expect((await worker.close()).reason).toBe('exited');
  });

  it('reports a handler error as a failed call and stays usable', async () => {
    const worker = spawnWorker(options());
    await expect(worker.call({ op: 'fail' })).rejects.toMatchObject({
      kind: 'failed',
      message: 'nope',
    });
    expect(await worker.call({ op: 'echo', value: 1 })).toBe(1);
    await worker.close();
  });

  it('runs with a cleared environment in a private folder that is removed after', async () => {
    // Nothing of the parent's environment reaches the worker, on any OS.
    process.env.IMAGEPREP_CANARY = 'canary-value';
    const worker = spawnWorker(options());
    delete process.env.IMAGEPREP_CANARY;
    const info = await worker.call<{
      cwd: string;
      env: string[];
      ppid: number;
      vips?: string;
      ortTelemetryOff?: string;
    }>({ op: 'info' });
    expect(info.env.map((name) => name.toUpperCase())).not.toContain('IMAGEPREP_CANARY');
    expect(info.env).toContain('VIPS_BLOCK_UNTRUSTED');
    expect(info.vips).toBe('1');
    expect(info.ortTelemetryOff).toBe('1');
    // What the host passes, plus what the OS adds to any child: macOS one variable; on Windows libuv adds the
    // user-profile set (the CI log: HOMEDRIVE, HOMEPATH and six more) whatever the environment says.
    const passed = [
      'TMPDIR',
      'TEMP',
      'TMP',
      'SYSTEMROOT',
      'VIPS_BLOCK_UNTRUSTED',
      'ORT_DISABLE_TELEMETRY',
    ];
    const added =
      process.platform === 'win32'
        ? [
            'HOMEDRIVE',
            'HOMEPATH',
            'LOGONSERVER',
            'PATH',
            'SYSTEMDRIVE',
            'USERDOMAIN',
            'USERNAME',
            'USERPROFILE',
            'WINDIR',
            'COMSPEC',
            'PATHEXT',
          ]
        : ['__CF_USER_TEXT_ENCODING'];
    const allowed = [...passed, ...added];
    expect(info.env.filter((name) => !allowed.includes(name.toUpperCase()))).toEqual([]);
    if (process.platform !== 'win32') {
      expect(
        info.env.filter((name) => !passed.includes(name.toUpperCase()) && name !== added[0]),
      ).toEqual([]);
    }
    expect(info.cwd.endsWith(worker.folder.split(/[\\/]/).pop() ?? '?')).toBe(true);
    expect(info.ppid).toBe(process.pid);
    expect(existsSync(worker.folder)).toBe(true);
    await worker.close();
    expect(existsSync(worker.folder)).toBe(false);
  });

  it('starts a worker with FONTCONFIG_FILE naming the given configuration in its own folder, only when asked', async () => {
    const xml = (dir: string) => `<fontconfig><cachedir>${dir}</cachedir></fontconfig>`;
    const worker = spawnWorker(options({ fontconfigXml: xml }));
    const info = await worker.call<{
      env: string[];
      fontconfig?: string;
      fontconfigText?: string;
      pango?: string;
    }>({ op: 'info' });
    const dir = path.join(worker.folder, 'fontconfig');
    expect(info.fontconfig).toBe(path.join(dir, 'fonts.conf'));
    expect(info.fontconfigText).toBe(xml(dir));
    expect(info.pango).toBe('fc');
    expect(info.env).not.toContain('FONTCONFIG_PATH');
    await worker.close();
    expect(existsSync(dir)).toBe(false);
    // a worker that draws no text gets none, whatever this process has
    const saved = process.env.FONTCONFIG_FILE;
    process.env.FONTCONFIG_FILE = '/etc/fonts/fonts.conf';
    const plain = spawnWorker(options());
    if (saved === undefined) delete process.env.FONTCONFIG_FILE;
    else process.env.FONTCONFIG_FILE = saved;
    expect((await plain.call<{ fontconfig?: string }>({ op: 'info' })).fontconfig).toBeUndefined();
    await plain.close();
    // through the contract's RunIn: the pipeline kind gets it, the others do not
    const runIn = createRunIn({ entries: { pipeline: entry, parse: entry }, fontconfigXml: xml });
    const limits = { deadlineMs: limit(20_000), memoryBytes: 2 ** 30 };
    const pipeline = await runIn<unknown, { fontconfigText?: string }>(
      'pipeline',
      { op: 'info' },
      limits,
    );
    expect(pipeline.fontconfigText).toMatch(/^<fontconfig><cachedir>.*fontconfig<\/cachedir>/);
    const parse = await runIn<unknown, { fontconfig?: string }>('parse', { op: 'info' }, limits);
    expect(parse.fontconfig).toBeUndefined();
  });

  it('can be told to cancel a request', async () => {
    const worker = spawnWorker(options());
    const pending = worker.call({ op: 'canceled' });
    await worker.ready;
    worker.cancel(1);
    expect(await pending).toBe('aborted');
    await worker.close();
  });

  it('is ended by its own watchdog at the time budget, even in a synchronous loop', async () => {
    const worker = spawnWorker(options({ budgetMs: 400, graceMs: limit(15_000) }));
    const call = worker.call({ op: 'spin' });
    await expect(call).rejects.toMatchObject({ kind: 'budget' });
    const exit = await worker.exited;
    expect(exit.reason).toBe('budget');
    expect(exit.signal === 'SIGKILL' || process.platform === 'win32').toBe(true);
  });

  it('is ended by its own watchdog at the memory cap', async () => {
    const worker = spawnWorker(options({ rssCapBytes: 250 << 20, budgetMs: limit(30_000) }));
    await expect(worker.call({ op: 'alloc' })).rejects.toMatchObject({ kind: 'memory' });
  });

  it('is killed by the host at the deadline when it does not end itself', async () => {
    // a deadline (budget + grace) of 200 ms, long before the worker's own 5 s budget
    const worker = spawnWorker(options({ budgetMs: 5000, graceMs: -4800 }));
    await expect(worker.call({ op: 'spin' })).rejects.toMatchObject({ kind: 'deadline' });
    expect(alive(worker.pid)).toBe(false);
  });

  it('names a crash and refuses a line over 1 MiB', async () => {
    await expect(runOnce(options(), { op: 'exit' })).rejects.toMatchObject({ kind: 'crashed' });
    const worker = spawnWorker(options());
    await expect(worker.call({ op: 'flood' })).rejects.toMatchObject({ kind: 'protocol' });
  });

  it('does not believe a worker that writes the watchdog prefix itself', async () => {
    await expect(runOnce(options(), { op: 'forge' })).rejects.toMatchObject({ kind: 'crashed' });
  });

  it('kills a worker that floods messages, per second and per call', async () => {
    const fast = spawnWorker(options({ maxMessagesPerSecond: 50 }));
    await expect(fast.call({ op: 'spam' })).rejects.toMatchObject({ kind: 'protocol' });
    const long = spawnWorker(options({ maxMessagesPerSecond: 1_000_000, maxMessagesPerCall: 20 }));
    await expect(long.call({ op: 'spam' })).rejects.toMatchObject({ kind: 'protocol' });
    expect(alive(long.pid)).toBe(false);
  });

  it('rejects a call made after the worker ended, and ignores a late kill', async () => {
    const worker = spawnWorker(options());
    await worker.call({ op: 'echo', value: 1 });
    await worker.close();
    await expect(worker.call({ op: 'echo', value: 2 })).rejects.toMatchObject({ kind: 'crashed' });
    worker.kill();
    worker.cancel();
  });

  it('runOnce returns the result and closes the worker', async () => {
    expect(await runOnce(options(), { op: 'echo', value: 7 })).toBe(7);
    expect(new ProcError('failed', 'x').kind).toBe('failed');
  });

  it('does not take a forged result line printed on stdout for a reply', async () => {
    const worker = spawnWorker(options());
    expect(await worker.call({ op: 'forge-stdout' })).toBe('real');
    await worker.close();
  });

  it('kills a worker that sends a reply to nothing on the channel', async () => {
    await expect(runOnce(options(), { op: 'forge-fd3' })).rejects.toMatchObject({
      kind: 'protocol',
    });
  });

  it('gets out when a worker locked a folder it made (chmod 000) and removes it afterward', async () => {
    const worker = spawnWorker(options());
    expect(await worker.call({ op: 'locked' })).toBe('locked');
    const exit = await worker.close();
    expect(exit.reason).toBe('exited');
    expect(existsSync(worker.folder)).toBe(false);
  });

  it('keeps a result written just before the worker exits, and settles ready if it never comes', async () => {
    expect(await runOnce(options(), { op: 'late-result' })).toBe('late');
    const worker = spawnWorker(options());
    void worker.call({ op: 'ready-never' }).catch(() => {});
    await worker.ready;
    await worker.exited;
  });

  it(
    'with a start limit, arms the budget once at ready and names a start that took too long',
    async () => {
      // never ready: ended by the start limit, long before the budget
      const worker = spawnWorker(options({ startTimeoutMs: 1 }));
      await expect(worker.call({ op: 'echo', value: 1 })).rejects.toMatchObject({
        kind: 'startup',
      });
      // ready in time: the budget's timer takes over, and a repeated `ready` does not push it back
      const hung = spawnWorker(
        options({ startTimeoutMs: limit(20_000), budgetMs: 1500, graceMs: 0 }),
      );
      await expect(hung.call({ op: 'ready-again' })).rejects.toMatchObject({
        kind: expect.stringMatching(/^(deadline|budget)$/),
      });
      expect(alive(hung.pid)).toBe(false);
      expect(() => spawnWorker(options({ startTimeoutMs: Number.NaN }))).toThrow(TypeError);
    },
    limit(15_000),
  );

  it('takes no answer from a worker it has decided to end, however long the kill takes', async () => {
    // Windows ends a tree with a program of its own (`taskkill`), and the worker goes on meanwhile
    const slowly = (pid: number) => void setTimeout(() => killTree(pid), 1500);
    const worker = spawnWorker(options({ startTimeoutMs: 1, killer: slowly }));
    await expect(worker.call({ op: 'echo', value: 1 })).rejects.toMatchObject({ kind: 'startup' });
    expect(alive(worker.pid)).toBe(false);
  });

  it('serves one request unless told it may be reused', async () => {
    const once = spawnWorker(options({ reuse: false }));
    expect(await once.call({ op: 'echo', value: 1 })).toBe(1);
    await expect(once.call({ op: 'echo', value: 2 })).rejects.toMatchObject({ kind: 'failed' });
    await once.close();
  });

  it('names the watchdog even after a flood of stderr', async () => {
    const worker = spawnWorker(options({ budgetMs: 1500, graceMs: limit(15_000) }));
    await expect(worker.call({ op: 'stderr-flood' })).rejects.toMatchObject({ kind: 'budget' });
  });

  it('turns a result over the line limit into a coded error, and cuts a long progress line', async () => {
    const worker = spawnWorker(options());
    await expect(worker.call({ op: 'big-result' })).rejects.toMatchObject({
      kind: 'failed',
      code: 'result_too_large',
    });
    await worker.close();
    await expect(runOnce(options(), { op: 'spam-progress' })).rejects.toMatchObject({
      kind: 'protocol',
    });
  });

  it('does not end the worker when the progress callback throws', async () => {
    const worker = spawnWorker(options());
    const result = await worker.call({ op: 'progress' }, () => {
      throw new Error('the caller\u2019s bug');
    });
    expect(result).toBe('done');
    await worker.close();
  });

  it('caps the bytes a worker may send in a second, and per call', async () => {
    await expect(
      runOnce(options({ maxBytesPerSecond: 2000 }), { op: 'spam' }),
    ).rejects.toMatchObject({ kind: 'protocol' });
    await expect(
      runOnce(options({ maxBytesPerCall: 2000, maxMessagesPerSecond: 1e9 }), { op: 'spam' }),
    ).rejects.toMatchObject({ kind: 'protocol' });
  });

  it('refuses limits that would switch the watchdog off, and leaks no folder when the spawn fails', () => {
    for (const bad of [Number.NaN, 0, -1, Infinity, undefined as unknown as number]) {
      expect(() => spawnWorker(options({ rssCapBytes: bad }))).toThrow(TypeError);
      expect(() => spawnWorker(options({ budgetMs: bad }))).toThrow(TypeError);
    }
    expect(() => spawnWorker(options({ readPaths: ['/tmp/a,b'] }))).toThrow(/comma/);
    expect(() => spawnWorker(options({ readPaths: ['/tmp/a*'] }))).toThrow(/star/);
  });

  it('works from a temp root and an entry whose path has a comma', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'with,comma-'));
    try {
      const copy = path.join(root, 'entry,x.mjs');
      copyFileSync(entry, copy);
      const worker = spawnWorker(options({ entry: copy, tempRoot: root }));
      expect(worker.folder.includes(',')).toBe(false);
      expect(await worker.call({ op: 'echo', value: 3 })).toBe(3);
      await worker.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('refuses a pid that is not a real child (with an injected kill: a regression must not reach kill(-1))', () => {
    const sent: number[] = [];
    const kill = (pid: number) => void sent.push(pid);
    const started: string[][] = [];
    const spawnSpy = ((_file: string, args: string[]) => {
      started.push(args);
      return { on: () => undefined };
    }) as unknown as typeof spawn;
    for (const pid of [0, 1, -5, Number.NaN, 1.5, Number.POSITIVE_INFINITY]) {
      killTree(pid, 'linux', { kill });
      killTree(pid, 'win32', { kill, spawn: spawnSpy });
    }
    expect(sent).toEqual([]);
    expect(started).toEqual([]);
    // a real pid: the group first, and the pid only when the group signal fails
    killTree(4242, 'linux', { kill });
    expect(sent).toEqual([-4242]);
    killTree(4243, 'linux', {
      kill: (pid) => {
        sent.push(pid);
        if (pid < 0) throw new Error('ESRCH');
      },
    });
    expect(sent).toEqual([-4242, -4243, 4243]);
    killTree(4244, 'linux', {
      groupOnly: true,
      kill: (pid) => {
        sent.push(pid);
        throw new Error('ESRCH');
      },
    });
    expect(sent).toEqual([-4242, -4243, 4243, -4244]);
    killTree(4245, 'win32', { kill, spawn: spawnSpy });
    expect(started).toEqual([['/pid', '4245', '/T', '/F']]);
  });

  it('never kills once the child is reaped, even in the window before its pipes close', async () => {
    const kills: number[] = [];
    const killer = (pid: number) => {
      kills.push(pid);
      killTree(pid);
    };
    const worker = spawnWorker(options({ killer }));
    await worker.ready;
    const child = (worker as unknown as { child: ChildProcess }).child;
    // Registered after the host's own `exit` listener, so this runs after the reap is recorded and before `close`.
    const inWindow = new Promise<void>((resolve) =>
      child.once('exit', () => {
        worker.kill();
        resolve();
      }),
    );
    void worker.call({ op: 'exit' }).catch(() => {});
    await inWindow;
    worker.kill();
    await worker.close(10);
    expect(kills).toEqual([]);
    expect((await worker.exited).reason).not.toBe('deadline');
    // the control: a live worker goes through the same killer
    const live = spawnWorker(options({ killer }));
    await live.ready;
    live.kill();
    expect((await live.exited).reason).toBe('deadline');
    expect(kills).toEqual([live.pid]);
  });
});
