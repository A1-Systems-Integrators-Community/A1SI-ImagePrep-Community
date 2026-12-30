// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// How a worker ends itself: its process group, or `taskkill /T` on Windows (`watchdog.ts`).
import { describe, expect, it } from 'vitest';
import { killOwnTree } from '../src/watchdog.js';

describe('killOwnTree', () => {
  const run = (platform: NodeJS.Platform, tree: boolean, failGroup = false) => {
    const calls: unknown[][] = [];
    const exit = ((code: number) => void calls.push(['exit', code])) as never;
    const kill = ((pid: number, signal: string) => {
      calls.push(['kill', pid, signal]);
      if (failGroup && pid < 0) throw new Error('ESRCH');
      return true;
    }) as never;
    const spawnLike = ((command: string) => void calls.push(['run', command])) as never;
    killOwnTree(tree, { platform, kill, exit, run: spawnLike });
    return calls;
  };

  it('takes the process group on POSIX, and only itself when it is not a leader', () => {
    expect(run('linux', false)).toEqual([
      ['kill', -process.pid, 'SIGKILL'],
      ['kill', process.pid, 'SIGKILL'],
      ['exit', 1],
    ]);
    expect(run('linux', false, true)[0]).toEqual(['kill', -process.pid, 'SIGKILL']);
  });

  it('uses taskkill on Windows only for a kind that may have children', () => {
    expect(run('win32', true)[0]?.[1]).toMatch(/taskkill\.exe$/);
    expect(run('win32', false)[0]).toEqual(['kill', process.pid, 'SIGKILL']);
  });
});
