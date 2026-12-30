// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { reportActivity } from '@/api/local';
import { useSessionStore } from '@/store/session';
import { useIdleLock } from '../useIdleLock';

vi.mock('@/api/local', () => ({ reportActivity: vi.fn() }));

const lock = vi.fn();
const real = useSessionStore.getState().lock;
const key = () => window.dispatchEvent(new KeyboardEvent('keydown'));
const seconds = (n: number) => vi.advanceTimersByTimeAsync(n * 1000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(reportActivity)
    .mockReset()
    .mockResolvedValue({} as never);
  lock.mockReset().mockResolvedValue(undefined);
  useSessionStore.setState({ lock });
});

afterEach(() => {
  vi.useRealTimers();
  useSessionStore.setState({ lock: real });
});

describe('useIdleLock', () => {
  it('reports and locks nothing without a timeout', async () => {
    renderHook(() => useIdleLock(null));
    key();
    await seconds(3600);
    expect(reportActivity).not.toHaveBeenCalled();
    expect(lock).not.toHaveBeenCalled();
  });

  it('reports input at most once a minute, with a last report for what fell inside it', async () => {
    renderHook(() => useIdleLock(15));
    key();
    expect(reportActivity).toHaveBeenCalledTimes(1);
    await seconds(10);
    key();
    key();
    await seconds(49);
    expect(reportActivity).toHaveBeenCalledTimes(1);
    await seconds(1);
    expect(reportActivity).toHaveBeenCalledTimes(2);
    // No input, no report: polling elsewhere extends nothing.
    await seconds(300);
    expect(reportActivity).toHaveBeenCalledTimes(2);
  });

  it('reports every half timeout when that is under a minute', async () => {
    renderHook(() => useIdleLock(1));
    key();
    await seconds(29);
    key();
    await seconds(1);
    expect(reportActivity).toHaveBeenCalledTimes(2);
  });

  it('locks once after the timeout without input', async () => {
    renderHook(() => useIdleLock(2));
    await seconds(115);
    expect(lock).not.toHaveBeenCalled();
    await seconds(20);
    expect(lock).toHaveBeenCalledTimes(1);
  });

  it('counts the timeout from the last input', async () => {
    renderHook(() => useIdleLock(2));
    await seconds(100);
    window.dispatchEvent(new Event('pointermove'));
    await seconds(100);
    expect(lock).not.toHaveBeenCalled();
    await seconds(25);
    expect(lock).toHaveBeenCalledTimes(1);
  });

  it('locks rather than extends on the first input after the computer slept', () => {
    renderHook(() => useIdleLock(2));
    vi.setSystemTime(Date.now() + 3_600_000);
    key();
    expect(lock).toHaveBeenCalledTimes(1);
    expect(reportActivity).not.toHaveBeenCalled();
  });

  it('survives a failed report and stops listening when unmounted', async () => {
    vi.mocked(reportActivity).mockRejectedValue(new Error('down'));
    const { unmount } = renderHook(() => useIdleLock(2));
    key();
    await seconds(1);
    key();
    unmount();
    key();
    await seconds(3600);
    expect(reportActivity).toHaveBeenCalledTimes(1);
    expect(lock).not.toHaveBeenCalled();
  });
});
