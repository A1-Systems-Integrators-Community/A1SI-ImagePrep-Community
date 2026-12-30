// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The cross-package interfaces of `engine/graph.json`, as types. They live here, in the package
// every other one may import.

// ---- Clock and configuration (everything that reads "now" takes a Clock, so tests move time) -------------------

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

/** Read once at the sidecar's start; the secrets come from the handshake line only. */
export interface EngineConfig {
  env: 'development' | 'desktop' | 'test';
  dataDir: string;
  /** The folder that all profiles of this install share. */
  installDir: string;
  /** `SECRET_KEY` from the handshake's `secrets` object. */
  secrets: { secretKey: string };
  /** The profile's keys live in a file (Linux with no keychain): `GET /local/status/` discloses it. */
  secretsInFile: boolean;
  gitSha: string;
}

/** The same object with every property non-enumerable: `JSON.stringify`, `util.inspect`, spreads, error reports and
 *  structured clones of a config or of `Deps` then carry no secret. (`obj.secretKey` still reads it.) */
export function concealed<T extends object>(value: T): T {
  const out = {} as T;
  for (const [key, v] of Object.entries(value)) {
    Object.defineProperty(out, key, { value: v, enumerable: false, writable: false });
  }
  return out;
}

/** An `EngineConfig` whose `secrets` are not enumerable (and neither are their fields). */
export function makeEngineConfig(input: EngineConfig): EngineConfig {
  const config = { ...input };
  Object.defineProperty(config, 'secrets', {
    value: concealed(input.secrets),
    enumerable: false,
    writable: false,
  });
  return config;
}

// ---- Tasks (jobs) --------------------------------------------------------------------------------------------

/** The engine's two queues; a module may bring one of its own (`JobsOptions.queues`). */
export type QueueName = 'quick' | 'pipeline' | (string & {});

/** Why a run ended without a result: `error` (it threw), `timeout`, `memory`, `crashed` (its worker or the host
 *  died under it, three times) or `cancelled` (a cancel the task did not obey within the grace period). */
export type FailureReason = 'error' | 'timeout' | 'memory' | 'crashed' | 'cancelled';

/** `RunIn` as a task sees it: the limits default to the task's own (the time left before its hard limit, the
 *  queue's memory limit, its abort signal). */
export type TaskRunIn = <P, R>(
  kind: WorkerKind,
  payload: P,
  limits?: Partial<RunLimits>,
) => Promise<R>;

export interface TaskContext {
  /** The QueuedTask id. */
  taskId: string;
  /** Earlier runs of this row: retries and crashes. */
  retries: number;
  kwargs: Record<string, unknown>;
  /** Aborted at the soft time limit, on a cancel, and when the app stops; the reason says which. */
  signal: AbortSignal;
  runIn: TaskRunIn;
  /** The queue's cap for one worker (what `runIn` gives a worker unless the call says otherwise). Hand it to the
   *  pre-admission estimate (`admit`), so a job planned above it is refused before anything is decoded. */
  memoryBytes: number;
  progress(fraction: number): void;
  log(message: string): void;
}

export interface TaskDefinition {
  name: string;
  queue: QueueName;
  /** Default 90 and 120 seconds. */
  softTimeLimitSeconds?: number;
  timeLimitSeconds?: number;
  /**
   * Queued by the supervisor every this many seconds, once defined (`SCHEDULES` holds the ones known at the start). Ignored when `createJobs` is given explicit `schedules`.
   */
  everySeconds?: number;
  /** Housekeeping nobody asked for, queued again when it is next due: `Jobs.busy` doesn't count it. */
  maintenance?: boolean;
  /** A failure `retryOn` accepts is queued again, `retryDelaySeconds * 2 ** retries` later, up to `maxRetries`. */
  maxRetries?: number;
  retryDelaySeconds?: number;
  retryOn?: (error: unknown) => boolean;
  /** Records a run that ended without a result; what it returns is the row's result. */
  onFailure?: (
    reason: FailureReason,
    args: readonly unknown[],
    kwargs: Record<string, unknown>,
  ) => unknown;
}

export type TaskBody<A extends readonly unknown[], R> = (args: A, ctx: TaskContext) => Promise<R>;

export interface EnqueueOptions {
  kwargs?: Record<string, unknown>;
  countdownSeconds?: number;
  /** Soft and hard seconds for this run, instead of the task's own. */
  limits?: { soft: number; hard: number };
}

export interface TaskHandle<A extends readonly unknown[]> {
  readonly name: string;
  /** Queue it; resolves to the QueuedTask id. */
  delay(args: A, options?: EnqueueOptions): Promise<string>;
}

export interface JobsApi {
  defineTask<A extends readonly unknown[], R>(
    definition: TaskDefinition,
    body: TaskBody<A, R>,
  ): TaskHandle<A>;
  /** Queues a task by name (its registration decides the queue and the limits). */
  enqueue(name: string, args: readonly unknown[], options?: EnqueueOptions): Promise<string>;
  /** Queues `member` once per argument list; after the last ends, `callback` gets the results (in queue order). */
  enqueueGroup(
    member: string,
    calls: readonly (readonly unknown[])[],
    callback: { name: string; kwargs?: Record<string, unknown> },
    options?: Pick<EnqueueOptions, 'limits'>,
  ): Promise<string>;
  /** A queued row is recorded as cancelled when claimed; a running one has its signal aborted. */
  cancel(id: string): Promise<boolean>;
}

// ---- Worker children (procs) ---------------------------------------------------------------------------------

/** The fixed list of what runs in a child process. */
export const WORKER_KINDS = ['parse', 'pipeline', 'upscale'] as const;
export type WorkerKind = (typeof WORKER_KINDS)[number];

export interface RunLimits {
  /** The hard wall-clock deadline: the host kills the child. */
  deadlineMs: number;
  /** Gives the worker's start its own limit: `deadlineMs` then runs from the worker's `ready`, so a slow start
   *  (or a slow staging) is not charged to the work. Without it the deadline runs from the call. */
  startTimeoutMs?: number;
  /** The self-watchdog's budget (RSS). */
  memoryBytes: number;
  /** Aborting asks the worker to cancel, and ends it if it does not (a job's cancel). */
  signal?: AbortSignal;
  /** A run whose failure the body handles: the queue does not record the task as killed for it. */
  bestEffort?: boolean;
  /** Progress from the worker as a fraction from 0 to 1 (the upscale's tiles). */
  onProgress?: (fraction: number) => void;
  /** Files put in the worker's private folder before it starts; the worker reads them by name from its working
   *  folder. A worker never gets a path into the library. */
  inputs?: readonly WorkerInput[];
  /** Called after the worker answered and before its folder is removed, with a resolver for names in that folder
   *  (no separator, no `..`, no link): read what the worker wrote there. */
  collect?: (file: (name: string) => string) => Promise<void> | void;
}

export interface WorkerInput {
  /** A plain file name in the worker's folder. */
  name: string;
  /** A host file, copied in from one descriptor (a regular file only: a link, FIFO or device is refused). */
  source?: string;
  /** Or bytes the host already holds. */
  data?: Uint8Array;
  /** A source larger than this is refused. */
  maxBytes?: number;
}

export interface WorkerContext {
  signal: AbortSignal;
  progress(fraction: number): void;
  log(message: string): void;
}

export type RunIn = <P, R>(kind: WorkerKind, payload: P, limits: RunLimits) => Promise<R>;

// ---- Pixels (pixels) -----------------------------------------------------------------------------------------

export type ColourSpace =
  'srgb' | 'display-p3' | 'adobe-rgb' | 'rec2020' | 'cmyk' | 'grey' | 'linear';

export interface Raster {
  width: number;
  height: number;
  channels: 1 | 2 | 3 | 4;
  depth: 8 | 16 | 32;
  data: Uint8Array | Uint16Array | Float32Array;
  colourSpace: ColourSpace;
  icc: Uint8Array | null;
}

export interface StepContext {
  signal: AbortSignal;
  log(message: string): void;
}
