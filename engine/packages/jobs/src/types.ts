// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The queue's public types. One table, `taskqueue_queuedtask`, in the app's own
// database, so a task is queued in the same transaction as the rows it works on.
import type {
  EnqueueOptions,
  FailureReason,
  JobsApi,
  QueueName,
  RunIn,
  TaskBody,
  TaskDefinition,
} from '@imageprep/contract';
import type { Db } from '@imageprep/db';

/** The engine's own queues. */
export const QUEUES: readonly QueueName[] = ['quick', 'pipeline'];

/** A queue beside them: how many of its tasks run at once, and the most one worker's resident memory may be. */
export interface QueueSpec {
  readonly name: QueueName;
  readonly slots: number;
  readonly memoryBytes: number;
}

/** A task's default time limits. */
export const DEFAULT_SOFT_SECONDS = 90;
export const DEFAULT_HARD_SECONDS = 120;
export const DEFAULT_RETRY_DELAY_SECONDS = 5;

export interface JobEnqueueOptions extends EnqueueOptions {
  /** Insert in the caller's transaction (a `tx` of the same database), so the row commits with the caller's. */
  db?: Db;
}

export interface RegisteredTask {
  definition: Required<Pick<TaskDefinition, 'name' | 'queue'>> & TaskDefinition;
  body: TaskBody<readonly unknown[], unknown>;
}

export interface Jobs extends JobsApi {
  enqueue(name: string, args: readonly unknown[], options?: JobEnqueueOptions): Promise<string>;
  enqueueGroup(
    member: string,
    calls: readonly (readonly unknown[])[],
    callback: { name: string; kwargs?: Record<string, unknown> },
    options?: { limits?: { soft: number; hard: number }; db?: Db },
  ): Promise<string>;
  /**
   * The job cancel's stamp: every RUNNING row of `name` whose first argument is `firstArg` gets
   * `cancel_requested_at` (the supervisor aborts its signal at its next look, and records it as `cancelled` if it is
   * still running `CANCEL_GRACE_MS` later). Returns how many rows.
   */
  requestCancel(name: string, firstArg: string, options?: { db?: Db }): Promise<number>;
  /** The registered task of that name. */
  task(name: string): RegisteredTask | undefined;
  /**
   * Whether work someone asked for is queued or running. Scheduled runs and `maintenance` tasks don't count. The shell asks
   * before it quits when its window is closed.
   */
  busy(): Promise<boolean>;
  /** Recovers what the last run left running, then claims and runs tasks until `stop`. */
  start(): Promise<void>;
  /** Stops claiming, aborts running tasks and puts them back on the queue (an app quit is not a crash). */
  stop(): Promise<void>;
  /** Runs due tasks in this call, one after another, without the supervisor's limits (tests and scripts). */
  runPending(queues?: readonly QueueName[], limit?: number): Promise<number>;
}

export interface JobsOptions {
  db: Db;
  /** Runs worker children; tasks reach it through `ctx.runIn`. Without one, `ctx.runIn` refuses. */
  runIn?: RunIn;
  /** More queues than `QUEUES` (a module's). */
  queues?: readonly QueueSpec[];
  /** Slots per queue; default quick 1, pipeline `pipelineSlots()`, another queue its own. */
  slots?: Partial<Record<QueueName, number>>;
  /** A worker's resident-memory cap by queue. */
  memoryLimits?: Partial<Record<QueueName, number>>;
  /** task name -> seconds between runs; default `SCHEDULES`. */
  schedules?: Record<string, number>;
  /** How often the supervisor looks at the queue (default 100 ms). */
  pollMs?: number;
  /** The time a cancelled task has to stop by itself before it is recorded as cancelled (default 30 s). */
  cancelGraceMs?: number;
  now?: () => Date;
  log?: (line: string) => void;
}

export type { FailureReason };
