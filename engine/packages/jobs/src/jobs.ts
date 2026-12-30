// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The task queue and its supervisor, in the host process.
//
// A task body runs here, on the host's event loop, and does its heavy work in worker children through `ctx.runIn`
// (`procs`): a worker is a process of its own with a time budget and a memory watchdog, so a decoder that crashes or
// runs away dies alone. A run's limits are enforced through the worker:
//
// - **Time:** at the soft limit the task's signal is aborted with `SoftTimeLimitExceeded` (a running worker is asked
//   to stop and killed 3 s later); at the hard limit the run is recorded as failed (`timeout`) and whatever it does
//   after is ignored. `ctx.runIn`'s default deadline is the time left before the hard limit.
// - **Memory:** each worker gets the queue's memory cap (`ctx.runIn`'s default); a worker killed for it fails the
//   run as `memory`.
// - **Crashes:** a worker that dies (a signal, a crash in native code) is a crash of the run, whatever the body did
//   with the error: the row is queued again, at most `MAX_CRASHES` times. Rows left `running` by a host that died are
//   queued again the same way at the next start (`recover`).
// - **Cancel:** a row's `cancel_requested_at` aborts its signal with `TaskCancelled` at the supervisor's next look
//   (once a second); a run still going `cancelGraceMs` later is recorded as `cancelled`.
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  type FailureReason,
  type QueueName,
  type RunLimits,
  type TaskBody,
  type TaskContext,
  type TaskDefinition,
  type TaskHandle,
  type WorkerKind,
} from '@imageprep/contract';
import { fromDbDate, toDbDate, tx, type Db, type TaskqueueQueuedtaskTable } from '@imageprep/db';
import { awake, ProcError } from '@imageprep/procs';
import type { Selectable } from 'kysely';
import { AppStopping, Retry, SoftTimeLimitExceeded, TaskCancelled } from './errors.js';
import {
  DEFAULT_HARD_SECONDS,
  DEFAULT_RETRY_DELAY_SECONDS,
  DEFAULT_SOFT_SECONDS,
  QUEUES,
  type JobEnqueueOptions,
  type Jobs,
  type JobsOptions,
  type RegisteredTask,
} from './types.js';

export type QueuedRow = Selectable<TaskqueueQueuedtaskTable>;

export const MAX_CRASHES = 3;
export const CANCEL_GRACE_MS = 30_000;
export const POLL_MS = 100;
/** Rows of a group written in one statement: 19 bound variables a row, 855 a statement (old builds stop at 999). */
export const GROUP_INSERT_ROWS = 45;
/** How often a running task's row is read for a cancel. */
export const CANCEL_CHECK_MS = 1000;
export const CLEANUP_EVERY_MS = 3600_000;
export const KEEP_FINISHED_MS = 24 * 3600_000;
/** How long `stop` waits for running bodies to notice their signal. */
export const STOP_WAIT_MS = 5000;
/**
 * task name -> seconds between runs. Database backups are the sidecar's own timer (`compose.ts`, `takeIfDue`), so
 * they are not a task here.
 */
export const SCHEDULES: Readonly<Record<string, number>> = {
  'images.purge_deleted_images': 24 * 3600,
};
/** The most a worker's resident memory may be, by queue. */
export const MEMORY_LIMITS: Readonly<Record<'quick' | 'pipeline', number>> = {
  quick: 2 * 1024 ** 3,
  pipeline: 8 * 1024 ** 3,
};

/**
 * A worker's cap by queue on this machine: the queue's ceiling (`MEMORY_LIMITS`) or, if less, half the machine's memory
 * shared by the queue's slots (`min(8 GiB, 0.5 x RAM / slots)` for the pipeline), so the slots running at once cannot
 * ask for more than half of it: a 16 GiB machine with 2 pipeline slots gets 4 GiB.
 */
export function workerMemoryCaps<Q extends string>(
  slots: Readonly<Record<Q, number>>,
  totalBytes: number = os.totalmem(),
  ceilings: Readonly<Record<string, number>> = MEMORY_LIMITS,
): Record<Q, number> {
  const cap = (queue: Q) =>
    Math.min(ceilings[queue]!, Math.floor((0.5 * totalBytes) / Math.max(1, slots[queue])));
  return Object.fromEntries((Object.keys(slots) as Q[]).map((q) => [q, cap(q)])) as Record<
    Q,
    number
  >;
}

/** Pipeline slots by machine memory: one per 8 GiB, 1 to 4. */
export function pipelineSlots(totalBytes: number = os.totalmem()): number {
  return Math.max(1, Math.min(4, Math.floor(totalBytes / 8 / 1024 ** 3)));
}

const newId = (): string => randomUUID().replaceAll('-', '');
const json = (value: unknown): string => JSON.stringify(value ?? null);
const parse = (text: string | null): unknown => (text === null ? null : JSON.parse(text));
const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** What ended a run from outside its body. */
type Kill = 'timeout' | 'memory' | 'crashed' | 'cancelled' | 'stopped';

interface Run {
  row: QueuedRow;
  queue: QueueName;
  started: number;
  controller: AbortController;
  /** Set when the run's outcome is decided outside its body: anything the body does after is ignored. */
  settled: boolean;
  /** A worker of this run was killed: the body's own outcome does not count (its process would have died). */
  killed: Kill | null;
  softSent: boolean;
  /** The cancel's stamp (ms), once a look has seen it. */
  cancelStamp: number | null;
  cancelSent: boolean;
  cancelChecked: number;
  done: Promise<void>;
}

/** Which kill a worker's `ProcError` means. `failed` (the worker answered with an error) and `aborted` are not. */
function killOf(error: unknown): Kill | null {
  if (!(error instanceof ProcError)) return null;
  switch (error.kind) {
    case 'memory':
      return 'memory';
    case 'budget':
    case 'deadline':
      return 'timeout';
    case 'crashed':
    case 'parent':
    case 'protocol':
      return 'crashed';
    default:
      return null;
  }
}

export function createJobs(options: JobsOptions): Jobs {
  const { db } = options;
  const now = options.now ?? (() => new Date());
  const log = options.log ?? (() => {});
  const registry = new Map<string, RegisteredTask>();
  const schedules: Record<string, number> = { ...(options.schedules ?? SCHEDULES) };
  const pollMs = options.pollMs ?? POLL_MS;
  const cancelGraceMs = options.cancelGraceMs ?? CANCEL_GRACE_MS;
  const more = options.queues ?? [];
  const queues: readonly QueueName[] = [...QUEUES, ...more.map((q) => q.name)];
  if (new Set(queues).size !== queues.length) throw new Error('a queue is named twice');
  const slotCounts: Record<string, number> = {
    quick: 1,
    pipeline: pipelineSlots(),
    ...Object.fromEntries(more.map((q) => [q.name, q.slots])),
    ...options.slots,
  };
  const memoryLimits: Record<string, number> = {
    ...workerMemoryCaps(slotCounts, os.totalmem(), {
      ...MEMORY_LIMITS,
      ...Object.fromEntries(more.map((q) => [q.name, q.memoryBytes])),
    }),
    ...options.memoryLimits,
  };
  const slots: { queue: QueueName; run: Run | null }[] = queues.flatMap((queue) =>
    Array.from({ length: slotCounts[queue]! }, () => ({ queue, run: null })),
  );
  const unknownLogged = new Set<string>();
  const nextRun = new Map<string, number>();
  let nextCleanup = 0;
  let timer: NodeJS.Timeout | null = null;
  let ticking: Promise<void> | null = null;
  let stopping = false;
  /** Runs whose body has ended and whose outcome is stored. */
  const finished = new WeakSet<Run>();

  // ---- queueing ---------------------------------------------------------------------------------------------

  function limitsOf(name: string, limits?: { soft: number; hard: number }) {
    const task = registry.get(name);
    if (!task && !unknownLogged.has(name)) {
      unknownLogged.add(name);
      log(`Task ${name} is queued but no task of that name is registered`);
    }
    return {
      queue: task?.definition.queue ?? 'quick',
      soft: limits?.soft ?? task?.definition.softTimeLimitSeconds ?? DEFAULT_SOFT_SECONDS,
      hard: limits?.hard ?? task?.definition.timeLimitSeconds ?? DEFAULT_HARD_SECONDS,
    };
  }

  function rowOf(
    name: string,
    args: readonly unknown[],
    extra: {
      kwargs?: Record<string, unknown>;
      countdownSeconds?: number;
      limits?: { soft: number; hard: number };
      group?: string | null;
      callback?: unknown;
    } = {},
  ): QueuedRow {
    const at = now();
    const { queue, soft, hard } = limitsOf(name, extra.limits);
    return {
      id: newId(),
      name,
      queue,
      args: json([...args]),
      kwargs: json(extra.kwargs ?? {}),
      status: 'queued',
      run_at: toDbDate(new Date(at.getTime() + (extra.countdownSeconds ?? 0) * 1000)),
      soft_time_limit: soft,
      time_limit: hard,
      retries: 0,
      crashes: 0,
      kill_reason: '',
      group: extra.group ?? null,
      callback: extra.callback === undefined ? null : json(extra.callback),
      result: null,
      created_at: toDbDate(at),
      started_at: null,
      finished_at: null,
      cancel_requested_at: null,
    };
  }

  async function enqueue(
    name: string,
    args: readonly unknown[],
    opts: JobEnqueueOptions = {},
  ): Promise<string> {
    if (!Array.isArray(args)) throw new TypeError('task arguments are a list');
    const row = rowOf(name, args, opts);
    await (opts.db ?? db).insertInto('taskqueue_queuedtask').values(row).execute();
    return row.id;
  }

  async function enqueueGroup(
    member: string,
    calls: readonly (readonly unknown[])[],
    callback: { name: string; kwargs?: Record<string, unknown> },
    opts: { limits?: { soft: number; hard: number }; db?: Db } = {},
  ): Promise<string> {
    const group = newId();
    const then = { name: callback.name, kwargs: callback.kwargs ?? {} };
    const base = now().getTime();
    // One microsecond apart, so the group's results come back in the order the calls were given.
    const rows = calls.map((args, i) => ({
      ...rowOf(member, args, { group, callback: then, limits: opts.limits }),
      created_at: microsAfter(base, i),
    }));
    // In chunks: one statement of thousands of rows passes SQLite's limit on bound variables (999 on old builds,
    // 19 a row). Atomic: in the caller's transaction, or in one of our own.
    const insert = async (executor: Db) => {
      for (let i = 0; i < rows.length; i += GROUP_INSERT_ROWS) {
        await executor
          .insertInto('taskqueue_queuedtask')
          .values(rows.slice(i, i + GROUP_INSERT_ROWS))
          .execute();
      }
    };
    if (rows.length) await (opts.db ? insert(opts.db) : tx(db, insert));
    return group;
  }

  function defineTask<A extends readonly unknown[], R>(
    definition: TaskDefinition,
    body: TaskBody<A, R>,
  ): TaskHandle<A> {
    if (!queues.includes(definition.queue)) throw new Error(`unknown queue ${definition.queue}`);
    if (registry.has(definition.name))
      throw new Error(`the task ${definition.name} is defined twice`);
    registry.set(definition.name, {
      definition,
      body: body as unknown as TaskBody<readonly unknown[], unknown>,
    });
    // a task that names its own schedule joins the supervisor's, unless the caller fixed the schedules
    if (definition.everySeconds !== undefined && options.schedules === undefined)
      schedules[definition.name] = definition.everySeconds;
    return {
      name: definition.name,
      delay: (args, opts) => enqueue(definition.name, args, opts),
    };
  }

  async function requestCancel(
    name: string,
    firstArg: string,
    opts: { db?: Db } = {},
  ): Promise<number> {
    const result = await (opts.db ?? db)
      .updateTable('taskqueue_queuedtask')
      .set({ cancel_requested_at: toDbDate(now()) })
      .where('name', '=', name)
      .where('status', '=', 'running')
      .where((eb) => eb(eb.fn('json_extract', ['args', eb.val('$[0]')]), '=', firstArg))
      .executeTakeFirst();
    return Number(result.numUpdatedRows);
  }

  async function cancel(id: string): Promise<boolean> {
    const at = toDbDate(now());
    const queued = await db
      .updateTable('taskqueue_queuedtask')
      .set({ kill_reason: 'cancelled' })
      .where('id', '=', id)
      .where('status', '=', 'queued')
      .executeTakeFirst();
    if (Number(queued.numUpdatedRows)) return true;
    const running = await db
      .updateTable('taskqueue_queuedtask')
      .set({ cancel_requested_at: at })
      .where('id', '=', id)
      .where('status', '=', 'running')
      .executeTakeFirst();
    return Number(running.numUpdatedRows) > 0;
  }

  async function busy(): Promise<boolean> {
    const unattended = [
      ...Object.keys(schedules),
      ...[...registry.values()]
        .filter((t) => t.definition.maintenance)
        .map((t) => t.definition.name),
    ];
    let query = db
      .selectFrom('taskqueue_queuedtask')
      .select('id')
      .where('status', 'in', ['queued', 'running']);
    // `not in ()` is not SQL
    if (unattended.length > 0) query = query.where('name', 'not in', unattended);
    return (await query.limit(1).executeTakeFirst()) !== undefined;
  }

  // ---- claiming and recording ----------------------------------------------------------------------------------

  /** The oldest due row of `queues`, marked running; null when none. One write transaction, so never two claims. */
  async function claim(queues: readonly QueueName[]): Promise<QueuedRow | null> {
    return tx(db, async (trx) => {
      const at = toDbDate(now());
      const row = await trx
        .selectFrom('taskqueue_queuedtask')
        .selectAll()
        .where('status', '=', 'queued')
        .where('queue', 'in', [...queues])
        .where('run_at', '<=', at)
        .orderBy('run_at')
        .orderBy('created_at')
        .limit(1)
        .executeTakeFirst();
      if (!row) return null;
      await trx
        .updateTable('taskqueue_queuedtask')
        .set({ status: 'running', started_at: at })
        .where('id', '=', row.id)
        .where('status', '=', 'queued')
        .execute();
      return { ...row, status: 'running', started_at: at };
    });
  }

  /**
   * Stores the outcome of a running row and, for the last member of a group, queues the group's callback in the same
   * transaction. Nothing happens when the row is no longer running (an outcome was recorded already).
   */
  async function finish(
    row: QueuedRow,
    status: 'done' | 'failed',
    result: unknown,
  ): Promise<boolean> {
    return tx(db, async (trx) => {
      const changed = await trx
        .updateTable('taskqueue_queuedtask')
        .set({ status, result: json(result), finished_at: toDbDate(now()) })
        .where('id', '=', row.id)
        .where('status', '=', 'running')
        .executeTakeFirst();
      if (!Number(changed.numUpdatedRows)) return false;
      if (row.group === null || row.callback === null) return true;
      const waiting = await trx
        .selectFrom('taskqueue_queuedtask')
        .select('id')
        .where('group', '=', row.group)
        .where('status', 'in', ['queued', 'running'])
        .limit(1)
        .executeTakeFirst();
      if (waiting) return true;
      const results = await trx
        .selectFrom('taskqueue_queuedtask')
        .select('result')
        .where('group', '=', row.group)
        .orderBy('created_at')
        .orderBy('id')
        .execute();
      const then = parse(row.callback) as { name: string; kwargs: Record<string, unknown> };
      await trx
        .insertInto('taskqueue_queuedtask')
        .values(rowOf(then.name, [results.map((r) => parse(r.result))], { kwargs: then.kwargs }))
        .execute();
      return true;
    });
  }

  async function failed(row: QueuedRow, reason: FailureReason, error?: unknown): Promise<void> {
    let result: unknown = {
      status: 'failed',
      error: error === undefined ? reason : message(error),
    };
    const hook = registry.get(row.name)?.definition.onFailure;
    if (hook) {
      try {
        result =
          (await hook(
            reason,
            parse(row.args) as unknown[],
            parse(row.kwargs) as Record<string, unknown>,
          )) || result;
      } catch (hookError) {
        log(
          `Task ${row.name} ${row.id}: recording its failure failed (${(hookError as Error).name})`,
        );
      }
    }
    await finish(row, 'failed', result);
  }

  async function requeue(row: QueuedRow, countdownSeconds: number): Promise<void> {
    await db
      .updateTable('taskqueue_queuedtask')
      .set((eb) => ({
        status: 'queued',
        retries: eb('retries', '+', 1),
        run_at: toDbDate(new Date(now().getTime() + countdownSeconds * 1000)),
      }))
      .where('id', '=', row.id)
      .where('status', '=', 'running')
      .execute();
  }

  /** A run whose worker or host died: queued again; past `MAX_CRASHES` it only records why when next claimed. */
  async function crashed(row: QueuedRow): Promise<void> {
    await db
      .updateTable('taskqueue_queuedtask')
      .set((eb) => ({
        status: 'queued',
        crashes: eb('crashes', '+', 1),
        kill_reason: row.crashes + 1 >= MAX_CRASHES ? 'crashed' : '',
        run_at: toDbDate(now()),
      }))
      .where('id', '=', row.id)
      .where('status', '=', 'running')
      .execute();
  }

  /** An app quit: back on the queue, not counted as a crash. */
  async function putBack(row: QueuedRow): Promise<void> {
    await db
      .updateTable('taskqueue_queuedtask')
      .set({ status: 'queued', run_at: toDbDate(now()) })
      .where('id', '=', row.id)
      .where('status', '=', 'running')
      .execute();
  }

  /** Records how an outside kill ended a run. */
  async function settleKill(run: Run, kill: Kill): Promise<void> {
    if (run.settled) return;
    run.settled = true;
    if (kill === 'crashed') await crashed(run.row);
    else if (kill === 'stopped') await putBack(run.row);
    else await failed(run.row, kill);
  }

  // ---- running one row -------------------------------------------------------------------------------------------

  function contextOf(run: Run): TaskContext {
    const { row } = run;
    return {
      taskId: row.id,
      retries: row.retries + row.crashes,
      kwargs: parse(row.kwargs) as Record<string, unknown>,
      signal: run.controller.signal,
      memoryBytes: memoryLimits[run.queue]!,
      progress: () => {},
      log: (line) => log(`Task ${row.name} ${row.id}: ${line}`),
      runIn: async <P, R>(kind: WorkerKind, payload: P, limits: Partial<RunLimits> = {}) => {
        if (!options.runIn) throw new Error('no worker runner is configured');
        const left = row.time_limit * 1000 - (awake.now() - run.started);
        try {
          return await options.runIn<P, R>(kind, payload, {
            ...limits,
            deadlineMs: Math.max(1000, Math.min(limits.deadlineMs ?? left, left)),
            memoryBytes: limits.memoryBytes ?? memoryLimits[run.queue]!,
            signal: limits.signal ?? run.controller.signal,
          });
        } catch (error) {
          if (!limits.bestEffort) run.killed ??= killOf(error);
          throw error;
        }
      },
    };
  }

  /** Runs a claimed row and records how it ended. No error gets out. */
  async function execute(run: Run): Promise<void> {
    const { row } = run;
    const task = registry.get(row.name);
    try {
      if (!task) {
        log(`Unknown task ${row.name}`);
        run.settled = true;
        await finish(row, 'failed', null);
        return;
      }
      if (row.kill_reason) {
        run.settled = true;
        await failed(row, row.kill_reason as FailureReason);
        return;
      }
      const args = parse(row.args) as unknown[];
      let outcome: { ok: true; value: unknown } | { ok: false; error: unknown };
      try {
        outcome = { ok: true, value: await task.body(args, contextOf(run)) };
      } catch (error) {
        outcome = { ok: false, error };
      }
      if (run.settled) return; // decided outside (the hard limit, a cancel past its grace, a stop)
      if (run.killed) return await settleKill(run, run.killed);
      const reason = run.controller.signal.reason as unknown;
      run.settled = true;
      if (outcome.ok) {
        await finish(row, 'done', outcome.value);
        return;
      }
      const error = outcome.error;
      if (error instanceof Retry) return await requeue(row, error.countdownSeconds);
      if (run.controller.signal.aborted) {
        if (reason instanceof AppStopping) return await putBack(row);
        if (reason instanceof TaskCancelled) return await failed(row, 'cancelled');
        log(`Task ${row.name} ${row.id} ran past its soft time limit`);
        return await failed(row, 'timeout');
      }
      if (error instanceof SoftTimeLimitExceeded) return await failed(row, 'timeout');
      const {
        maxRetries = 0,
        retryOn,
        retryDelaySeconds = DEFAULT_RETRY_DELAY_SECONDS,
      } = task.definition;
      if (retryOn?.(error) && row.retries < maxRetries) {
        log(`Task ${row.name} ${row.id}: ${(error as Error).name ?? 'error'}, retrying`);
        return await requeue(row, retryDelaySeconds * 2 ** row.retries);
      }
      log(`Task ${row.name} ${row.id} failed (${error instanceof Error ? error.name : 'error'})`);
      await failed(row, 'error', error);
    } catch (bookkeeping) {
      // A busy database while recording: the row stays running and the next start recovers it.
      log(
        `Task ${row.name} ${row.id}: recording its outcome failed (${(bookkeeping as Error).name})`,
      );
    }
  }

  function begin(row: QueuedRow, queue: QueueName): Run {
    const run: Run = {
      row,
      queue,
      started: awake.now(),
      controller: new AbortController(),
      settled: false,
      killed: null,
      softSent: false,
      cancelStamp: null,
      cancelSent: false,
      cancelChecked: -Infinity,
      done: Promise.resolve(),
    };
    run.done = execute(run);
    return run;
  }

  // ---- the supervisor ---------------------------------------------------------------------------------------

  async function watch(slot: { run: Run | null }, at: number): Promise<void> {
    const run = slot.run!;
    const elapsed = at - run.started;
    if (finished.has(run)) {
      slot.run = null;
      return;
    }
    if (run.settled) return; // its outcome is being stored
    if (elapsed > run.row.time_limit * 1000) {
      log(`Task ${run.row.name} ${run.row.id} killed: timeout limit`);
      run.controller.abort(new SoftTimeLimitExceeded());
      await settleKill(run, 'timeout');
      slot.run = null;
      return;
    }
    if (!run.softSent && elapsed > run.row.soft_time_limit * 1000) {
      run.softSent = true;
      run.controller.abort(new SoftTimeLimitExceeded());
    }
    if (at - run.cancelChecked >= CANCEL_CHECK_MS) {
      run.cancelChecked = at;
      const asked = await db
        .selectFrom('taskqueue_queuedtask')
        .select('cancel_requested_at')
        .where('id', '=', run.row.id)
        .executeTakeFirst();
      if (asked?.cancel_requested_at) {
        run.cancelStamp = fromDbDate(asked.cancel_requested_at).getTime();
        if (!run.cancelSent) {
          run.cancelSent = true;
          run.controller.abort(new TaskCancelled());
        }
      }
    }
    // The grace is counted from the request, not from when this look saw it.
    if (
      run.cancelStamp !== null &&
      !run.row.kill_reason &&
      now().getTime() - run.cancelStamp > cancelGraceMs &&
      !run.settled
    ) {
      log(`Task ${run.row.name} ${run.row.id} killed: cancelled limit`);
      await settleKill(run, 'cancelled');
      slot.run = null;
    }
  }

  async function schedule(at: number): Promise<void> {
    for (const [name, every] of Object.entries(schedules)) {
      if (at < (nextRun.get(name) ?? 0)) continue;
      nextRun.set(name, at + every * 1000);
      const waiting = await db
        .selectFrom('taskqueue_queuedtask')
        .select('id')
        .where('name', '=', name)
        .where('status', 'in', ['queued', 'running'])
        .limit(1)
        .executeTakeFirst();
      if (!waiting) {
        await db
          .insertInto('taskqueue_queuedtask')
          .values(
            rowOf(name, [], {
              limits: { soft: DEFAULT_SOFT_SECONDS, hard: DEFAULT_HARD_SECONDS },
            }),
          )
          .execute();
      }
    }
    if (at >= nextCleanup) {
      nextCleanup = at + CLEANUP_EVERY_MS;
      await cleanup();
    }
  }

  /** Drops finished rows a day old (a group's only once none of it is waiting). */
  async function cleanup(): Promise<number> {
    const cutoff = toDbDate(new Date(now().getTime() - KEEP_FINISHED_MS));
    const result = await db
      .deleteFrom('taskqueue_queuedtask')
      .where('status', 'in', ['done', 'failed'])
      .where('finished_at', '<', cutoff)
      .where((eb) =>
        eb.or([
          eb('group', 'is', null),
          eb(
            'group',
            'not in',
            eb
              .selectFrom('taskqueue_queuedtask as w')
              .select('w.group')
              .where('w.status', 'in', ['queued', 'running'])
              .where('w.group', 'is not', null),
          ),
        ]),
      )
      .executeTakeFirst();
    return Number(result.numDeletedRows);
  }

  async function tick(): Promise<void> {
    const at = awake.now();
    await schedule(at);
    for (const slot of slots) {
      if (stopping) return;
      if (slot.run) await watch(slot, at);
      if (slot.run) continue;
      const row = await claim([slot.queue]);
      if (row) {
        const run = begin(row, slot.queue);
        slot.run = run;
        void run.done.then(() => finished.add(run));
      }
    }
  }

  async function recover(): Promise<number> {
    const orphans = await db
      .selectFrom('taskqueue_queuedtask')
      .selectAll()
      .where('status', '=', 'running')
      .execute();
    for (const row of orphans) await crashed(row);
    if (orphans.length) log(`Recovered ${orphans.length} tasks left running`);
    return orphans.length;
  }

  function loop(): void {
    timer = setTimeout(() => {
      ticking = tick()
        .catch((error: unknown) => log(`Supervisor tick failed (${(error as Error).name})`))
        .finally(() => {
          ticking = null;
          if (!stopping) loop();
        });
    }, pollMs);
  }

  async function start(): Promise<void> {
    stopping = false;
    await recover();
    loop();
  }

  async function stop(): Promise<void> {
    stopping = true;
    if (timer) clearTimeout(timer);
    timer = null;
    await ticking;
    const running = slots.flatMap((slot) => (slot.run ? [slot.run] : []));
    for (const run of running) run.controller.abort(new AppStopping());
    const deadline = new Promise((resolve) => setTimeout(resolve, STOP_WAIT_MS).unref());
    await Promise.race([Promise.all(running.map((r) => r.done)), deadline]);
    for (const run of running) await settleKill(run, 'stopped');
    for (const slot of slots) slot.run = null;
  }

  /** Runs due tasks here, one after another, until none is left (or `limit`); returns how many ran. */
  async function runPending(from: readonly QueueName[] = queues, limit = 1000): Promise<number> {
    let ran = 0;
    while (ran < limit) {
      const row = await claim(from);
      if (!row) break;
      await begin(row, row.queue as QueueName).done;
      ran += 1;
    }
    return ran;
  }

  return {
    defineTask,
    enqueue,
    enqueueGroup,
    cancel,
    requestCancel,
    task: (name) => registry.get(name),
    busy,
    start,
    stop,
    runPending,
    internals: { claim, recover, cleanup, schedule, tick, slots, finish },
  } as Jobs & { internals: JobsInternals };
}

/**
 * `baseMs` plus `micros` microseconds, as the database writes a time (six decimals). The whole milliseconds are carried
 * into the date, so the stamps stay distinct and in order for any number of calls (a clamp would merge them).
 */
export function microsAfter(baseMs: number, micros: number): string {
  const text = toDbDate(new Date(baseMs + Math.floor(micros / 1000)));
  const [head, frac] = text.split('.') as [string, string];
  return `${head}.${String(Number(frac) + (micros % 1000)).padStart(6, '0')}`;
}

export interface JobsInternals {
  claim(queues: readonly QueueName[]): Promise<QueuedRow | null>;
  recover(): Promise<number>;
  cleanup(): Promise<number>;
  schedule(at: number): Promise<void>;
  tick(): Promise<void>;
  slots: { queue: QueueName; run: unknown }[];
  finish(row: QueuedRow, status: 'done' | 'failed', result: unknown): Promise<boolean>;
}
