// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useRef, useCallback, useState } from 'react';
import { useProcessingStore } from '@/store/processing';
import type { JobStatus } from '@/types';

const POLL_INTERVAL_MS = 3000;

const TERMINAL_STATUSES: JobStatus[] = ['completed', 'failed', 'cancelled', 'partial'];

function isTerminal(status: JobStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

interface UseJobPollingOptions {
  /** Called when any job transitions to a terminal state. */
  onJobComplete?: (jobId: string, status: JobStatus) => void;
}

/**
 * Poll active job statuses every 3 seconds.
 * Automatically stops polling when all tracked jobs reach a terminal state.
 *
 * Returns `consecutiveFailures`: how many poll rounds in a row got no answer for any job (network
 * down, API failing). Any successful answer resets it to 0, so the UI can say updates are paused.
 */
export function useJobPolling(
  jobIds: string[],
  options: UseJobPollingOptions = {},
): { consecutiveFailures: number } {
  const { onJobComplete } = options;
  const pollJobStatus = useProcessingStore((s) => s.pollJobStatus);
  const activeJobs = useProcessingStore((s) => s.activeJobs);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const onJobCompleteRef = useRef(onJobComplete);
  useEffect(() => {
    onJobCompleteRef.current = onJobComplete;
  }, [onJobComplete]);

  // Track which job IDs we have already reported as complete
  const reportedRef = useRef<Set<string>>(new Set());
  const [consecutiveFailures, setConsecutiveFailures] = useState(0);

  // A round that waits (for a slow answer, or an engine on its way) is not stacked on: the next tick waits for it
  const running = useRef(false);
  const poll = useCallback(async () => {
    if (running.current) return;
    const pending = jobIds.filter((id) => {
      const job = activeJobs.get(id);
      return !job || !isTerminal(job.status);
    });
    if (pending.length === 0) return;
    // A failed poll is retried next interval; the round counts as failed only if no job answered.
    running.current = true;
    const results = await Promise.allSettled(
      pending.map(async (id) => {
        const updated = await pollJobStatus(id);
        if (isTerminal(updated.status) && !reportedRef.current.has(id)) {
          reportedRef.current.add(id);
          onJobCompleteRef.current?.(id, updated.status);
        }
      }),
    );
    running.current = false;
    const anyAnswered = results.some((r) => r.status === 'fulfilled');
    setConsecutiveFailures((n) => (anyAnswered ? 0 : n + 1));
  }, [jobIds, activeJobs, pollJobStatus]);

  useEffect(() => {
    if (jobIds.length === 0) return;

    // Check if all jobs are already terminal
    const allTerminal = jobIds.every((id) => {
      const job = activeJobs.get(id);
      return job && isTerminal(job.status);
    });
    if (allTerminal) return;

    // Start polling
    intervalRef.current = setInterval(poll, POLL_INTERVAL_MS);

    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, [jobIds, activeJobs, poll]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, []);

  return { consecutiveFailures };
}
