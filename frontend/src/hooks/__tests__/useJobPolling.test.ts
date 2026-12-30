// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { ProcessingJob, JobStatus } from '@/types';

// Mock processing store
const mockPollJobStatus = vi.fn();
const mockActiveJobs = new Map<string, ProcessingJob>();

vi.mock('@/store/processing', () => ({
  useProcessingStore: Object.assign(
    (
      selector: (s: {
        pollJobStatus: typeof mockPollJobStatus;
        activeJobs: typeof mockActiveJobs;
      }) => unknown,
    ) => selector({ pollJobStatus: mockPollJobStatus, activeJobs: mockActiveJobs }),
    {
      getState: () => ({ pollJobStatus: mockPollJobStatus, activeJobs: mockActiveJobs }),
    },
  ),
}));

import { useJobPolling } from '../useJobPolling';

function makeJob(id: string, status: JobStatus): ProcessingJob {
  return {
    id,
    name: 'Job',
    organization: 1,
    created_by: 1,
    created_by_username: 'user-1',
    batch: null,
    preset: 'preset-1',
    preset_name: null,
    options_snapshot: {},
    status,
    total_images: 10,
    completed_images: status === 'completed' ? 10 : 0,
    failed_images: 0,
    progress_percent: status === 'completed' ? 100 : 0,
    stage: '',
    image_progress: 0,
    image_eta_seconds: null,
    error_summary: null,
    started_at: null,
    completed_at: null,
    created_at: '2025-06-01T00:00:00Z',
  };
}

describe('useJobPolling', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mockActiveJobs.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not poll when jobIds is empty', () => {
    renderHook(() => useJobPolling([]));
    vi.advanceTimersByTime(10000);
    expect(mockPollJobStatus).not.toHaveBeenCalled();
  });

  it('waits for a slow round instead of asking again on top of it', async () => {
    let answer: (job: ProcessingJob) => void = () => {};
    mockPollJobStatus.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    renderHook(() => useJobPolling(['job-1']));
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    expect(mockPollJobStatus).toHaveBeenCalledTimes(1);
    answer(makeJob('job-1', 'running'));
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(mockPollJobStatus).toHaveBeenCalledTimes(2);
  });

  it('polls at 3-second intervals for active jobs', () => {
    mockPollJobStatus.mockResolvedValue(makeJob('job-1', 'running'));

    renderHook(() => useJobPolling(['job-1']));

    // Should not have polled immediately (it uses setInterval, not immediate)
    expect(mockPollJobStatus).not.toHaveBeenCalled();

    // After 3 seconds, should poll
    vi.advanceTimersByTime(3000);
    expect(mockPollJobStatus).toHaveBeenCalledWith('job-1');
  });

  it('does not poll jobs that are already terminal', () => {
    const completedJob = makeJob('job-1', 'completed');
    mockActiveJobs.set('job-1', completedJob);

    renderHook(() => useJobPolling(['job-1']));
    vi.advanceTimersByTime(10000);
    expect(mockPollJobStatus).not.toHaveBeenCalled();
  });

  it('calls onJobComplete when a job reaches terminal status', async () => {
    const onJobComplete = vi.fn();
    mockPollJobStatus.mockResolvedValue(makeJob('job-1', 'completed'));

    renderHook(() => useJobPolling(['job-1'], { onJobComplete }));

    vi.advanceTimersByTime(3000);
    // Allow promise microtasks to flush
    await vi.advanceTimersByTimeAsync(0);

    expect(onJobComplete).toHaveBeenCalledWith('job-1', 'completed');
  });

  it('counts poll rounds in a row with no answer and resets on the next answer', async () => {
    const ids = ['job-1'];
    mockPollJobStatus.mockRejectedValue(new Error('network down'));
    const { result } = renderHook(() => useJobPolling(ids));
    expect(result.current.consecutiveFailures).toBe(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    expect(result.current.consecutiveFailures).toBe(3);

    mockPollJobStatus.mockResolvedValue(makeJob('job-1', 'running'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(result.current.consecutiveFailures).toBe(0);
  });

  it('does not count a round in which any job answered', async () => {
    const ids = ['job-1', 'job-2'];
    function pollOne(id: string) {
      if (id === 'job-1') return Promise.reject(new Error('one job failed'));
      return Promise.resolve(makeJob(id, 'running'));
    }
    mockPollJobStatus.mockImplementation(pollOne);
    const { result } = renderHook(() => useJobPolling(ids));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(mockPollJobStatus).toHaveBeenCalledWith('job-2');
    expect(result.current.consecutiveFailures).toBe(0);
  });

  it('cleans up interval on unmount', () => {
    mockPollJobStatus.mockResolvedValue(makeJob('job-1', 'running'));

    const { unmount } = renderHook(() => useJobPolling(['job-1']));
    unmount();

    vi.advanceTimersByTime(10000);
    expect(mockPollJobStatus).not.toHaveBeenCalled();
  });
});
