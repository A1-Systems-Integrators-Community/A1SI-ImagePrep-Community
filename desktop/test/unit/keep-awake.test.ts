// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineWork } from '../../src/bridge/main-call';
import { keepAwake, progressMark } from '../../src/keep-awake';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const idle: EngineWork = { busy: false, progress: null };
const busy: EngineWork = { busy: true, progress: 0.25 };

function setup() {
  let held = 0;
  const release = vi.fn(() => void (held -= 1));
  const hold = vi.fn(() => {
    held += 1;
    return release;
  });
  const working = vi.fn(() => false);
  const queued = vi.fn(async (): Promise<EngineWork | null> => idle);
  const progress = vi.fn();
  const stop = keepAwake({ working, queued, hold, progress, everyMs: 100, busyMs: 100 });
  const look = () => vi.advanceTimersByTimeAsync(100);
  return { working, progress, queued, hold, stop, look, held: () => held };
}

describe('keeping the computer awake', () => {
  it('asks once while jobs or a transfer run, and lets go when they end', async () => {
    const { working, queued, hold, look, held } = setup();
    await look();
    expect(held()).toBe(0);
    queued.mockResolvedValue(busy);
    await look();
    await look();
    expect([held(), hold.mock.calls.length]).toEqual([1, 1]);
    queued.mockResolvedValue(idle);
    working.mockReturnValue(true);
    await look();
    expect(held()).toBe(1);
    working.mockReturnValue(false);
    await look();
    expect(held()).toBe(0);
  });

  it('changes nothing while the engine can’t say', async () => {
    const { queued, look, held } = setup();
    queued.mockResolvedValue(null);
    await look();
    expect(held()).toBe(0);
    queued.mockResolvedValue(busy);
    await look();
    queued.mockRejectedValue(new Error('gone'));
    await look();
    expect(held()).toBe(1);
  });

  it('lets go at the end, an answer still on its way included', async () => {
    const { queued, stop, look, held, hold } = setup();
    queued.mockResolvedValue(busy);
    await look();
    let answer: (work: EngineWork) => void = () => {};
    queued.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await look();
    stop();
    answer(busy);
    await look();
    expect([held(), hold.mock.calls.length]).toEqual([0, 1]);
  });
});

describe('how far the work has got', () => {
  it('is what the queue says while it holds work, and nothing after', async () => {
    const { queued, progress, look } = setup();
    queued.mockResolvedValue(busy);
    await look();
    queued.mockResolvedValue(null);
    await look();
    queued.mockResolvedValue({ busy: false, progress: 1 });
    await look();
    // An engine that can't say changes nothing
    expect(progress.mock.calls).toEqual([[0.25], [null]]);
  });

  it('is looked at more often while there is work', async () => {
    const queued = vi.fn(async () => busy);
    const stop = keepAwake({ working: () => false, queued, hold: () => () => {} });
    await vi.advanceTimersByTimeAsync(15_000);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(queued).toHaveBeenCalledTimes(4);
    stop();
  });
});

describe('the mark on the taskbar', () => {
  it('shows a transfer before the jobs, each change once, and goes with the last of them', () => {
    const set = vi.fn();
    const mark = progressMark(set);
    mark.jobs(null);
    expect(set).not.toHaveBeenCalled();
    mark.jobs(0.5);
    mark.transfer({ operation: 'import-folder', done: 3, total: null });
    mark.transfer({ operation: 'import-folder', done: 4, total: null });
    mark.transfer({ operation: 'import-folder', done: 10, total: 40 });
    mark.jobs(0.75);
    mark.transfer(null);
    mark.jobs(null);
    // Above 1: something runs, and nobody knows how far; below 0: no mark
    expect(set.mock.calls.flat()).toEqual([0.5, 2, 0.25, 0.75, -1]);
  });
});
