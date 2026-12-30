// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// @imageprep/jobs: the package's only public surface. The task queue, its supervisor and the schedules.
export {
  CANCEL_CHECK_MS,
  CANCEL_GRACE_MS,
  createJobs,
  MAX_CRASHES,
  MEMORY_LIMITS,
  microsAfter,
  pipelineSlots,
  workerMemoryCaps,
  SCHEDULES,
  type JobsInternals,
  type QueuedRow,
} from './jobs.js';
export { AppStopping, Retry, SoftTimeLimitExceeded, TaskCancelled } from './errors.js';
export {
  DEFAULT_HARD_SECONDS,
  DEFAULT_SOFT_SECONDS,
  QUEUES,
  type JobEnqueueOptions,
  type Jobs,
  type JobsOptions,
  type QueueSpec,
  type RegisteredTask,
} from './types.js';
