// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The supervisor with REAL worker
// children (`createRunIn` over a bundled entry). It runs tasks, enforces the soft and hard time limits and the memory
// limit, and recovers what a dead worker or a dead host left. A worker that is SIGKILLed under a task is the
// "killed worker" case: the row is queued again and, after MAX_CRASHES, recorded as failed.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { RunIn, RunLimits } from '@imageprep/contract';
import { migrate, openDatabase, toDbDate, type Db } from '@imageprep/db';
import { createRunIn, ProcError } from '@imageprep/procs';
import {
  createJobs,
  MAX_CRASHES,
  MEMORY_LIMITS,
  pipelineSlots,
  SCHEDULES,
  workerMemoryCaps,
  SoftTimeLimitExceeded,
  TaskCancelled,
  type Jobs,
  type JobsInternals,
  type JobsOptions,
} from '../src/index.js';
import { removeBundle, until, workerBundle } from './bundle.js';
import { limit } from '../../../test/machine.mjs';

let entry: string;
let temp: string;
let db: Db;
let jobs: (Jobs & { internals: JobsInternals }) | null = null;

beforeAll(async () => {
  entry = await workerBundle();
  temp = mkdtempSync(path.join(os.tmpdir(), 'imageprep-jobs-run-'));
});
afterAll(() => {
  removeBundle();
  rmSync(temp, { recursive: true, force: true });
});
beforeEach(async () => {
  db = await openDatabase({ path: ':memory:' });
  migrate(db);
});
afterEach(async () => {
  await jobs?.stop();
  jobs = null;
  await db.destroy();
});

function make(options: Partial<JobsOptions> = {}) {
  jobs = createJobs({
    db,
    schedules: {},
    pollMs: 20,
    runIn: createRunIn({ entries: { pipeline: entry }, tempRoot: temp }),
    ...options,
  }) as Jobs & { internals: JobsInternals };
  return jobs;
}

const row = (id: string) =>
  db.selectFrom('taskqueue_queuedtask').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const result = async (id: string) => JSON.parse((await row(id)).result ?? 'null');
const finished = (id: string) => async () => ['done', 'failed'].includes((await row(id)).status);
const hook = { onFailure: (reason: string) => ({ status: 'failed', reason }) };

describe('a task runs under the supervisor', () => {
  it('test_a_task_runs_in_a_worker_process', async () => {
    const j = make();
    j.defineTask<[number], unknown>(
      { name: 'sample.in_worker', queue: 'pipeline' },
      async ([v], ctx) => ctx.runIn('pipeline', { op: 'echo', value: v * 2 }),
    );
    const id = await j.enqueue('sample.in_worker', [21]);
    await j.start();
    await until(finished(id));
    expect([(await row(id)).status, await result(id)]).toEqual(['done', 42]);
  });

  it('the worker gets the queue memory limit, the time left and the task signal unless the call says otherwise', async () => {
    const seen: RunLimits[] = [];
    const fake: RunIn = async (_kind, _payload, limits) => {
      seen.push(limits);
      return 'ok' as never;
    };
    const j = make({
      runIn: fake,
      memoryLimits: { quick: 123 * 2 ** 20, pipeline: MEMORY_LIMITS.pipeline },
    });
    j.defineTask({ name: 'a', queue: 'quick', timeLimitSeconds: 50 }, async (_a, ctx) => {
      await ctx.runIn('pipeline', {});
      await ctx.runIn('pipeline', {}, { deadlineMs: 5, memoryBytes: 7 });
      await ctx.runIn('pipeline', {}, { deadlineMs: 10_000_000 });
      return null;
    });
    j.defineTask({ name: 'b', queue: 'pipeline' }, async (_a, ctx) => ctx.runIn('pipeline', {}));
    await j.enqueue('a', []);
    await j.runPending(['quick']);
    await j.enqueue('b', []);
    await j.runPending(['pipeline']);
    expect(seen[0]!.memoryBytes).toBe(123 * 2 ** 20);
    expect(seen[0]!.deadlineMs).toBeLessThanOrEqual(50_000);
    expect(seen[0]!.deadlineMs).toBeGreaterThan(40_000);
    expect(seen[0]!.signal).toBeInstanceOf(AbortSignal);
    // a call may ask for less, never for more than the time left; at least one second
    expect([seen[1]!.deadlineMs, seen[1]!.memoryBytes]).toEqual([1000, 7]);
    expect(seen[2]!.deadlineMs).toBeLessThanOrEqual(50_000);
    expect(seen[3]!.memoryBytes).toBe(MEMORY_LIMITS.pipeline);
  });

  it('a task with no worker runner configured cannot run a worker', async () => {
    const j = make({ runIn: undefined });
    const bare = createJobs({ db, schedules: {} });
    bare.defineTask({ name: 'x', queue: 'quick', ...hook }, async (_a, ctx) =>
      ctx.runIn('pipeline', {}),
    );
    const id = await bare.enqueue('x', []);
    await bare.runPending();
    expect((await row(id)).status).toBe('failed');
    void j;
  });

  it('a worker that answers with an error is a normal error of the body', async () => {
    const j = make();
    j.defineTask({ name: 'sample.bad_op', queue: 'quick' }, async (_a, ctx) =>
      ctx.runIn('pipeline', { op: 'nope' }),
    );
    const id = await j.enqueue('sample.bad_op', []);
    await j.runPending();
    const r = await row(id);
    expect([r.status, r.crashes, (await result(id)).status]).toEqual(['failed', 0, 'failed']);
  });
});

describe('time limits', () => {
  it('test_a_task_past_its_hard_limit_is_killed_and_recorded', async () => {
    const j = make();
    // ignores its signal: only the hard limit ends it
    j.defineTask(
      {
        name: 'sample.sleeps',
        queue: 'quick',
        softTimeLimitSeconds: 100,
        timeLimitSeconds: 1,
        ...hook,
      },
      () => new Promise<never>(() => {}),
    );
    const id = await j.enqueue('sample.sleeps', [60]);
    const started = Date.now();
    await j.start();
    await until(finished(id));
    expect([(await row(id)).status, await result(id)]).toEqual([
      'failed',
      { status: 'failed', reason: 'timeout' },
    ]);
    expect(Date.now() - started).toBeLessThan(10_000);
    // the slot is free again
    j.defineTask({ name: 'sample.after', queue: 'quick' }, async () => 'next');
    const next = await j.enqueue('sample.after', []);
    await until(finished(next));
    expect(await result(next)).toBe('next');
  });

  it('a worker past the time the task has left is killed and the task fails as a timeout', async () => {
    const j = make();
    j.defineTask(
      {
        name: 'sample.long_worker',
        queue: 'quick',
        softTimeLimitSeconds: 100,
        timeLimitSeconds: 2,
        ...hook,
      },
      async (_a, ctx) => ctx.runIn('pipeline', { op: 'sleep', ms: 60_000 }),
    );
    const id = await j.enqueue('sample.long_worker', []);
    await j.start();
    await until(finished(id));
    expect(await result(id)).toEqual({ status: 'failed', reason: 'timeout' });
  });

  it('test_a_task_gets_a_soft_limit_it_can_catch', async () => {
    const j = make();
    j.defineTask(
      { name: 'sample.soft', queue: 'quick', softTimeLimitSeconds: 1, timeLimitSeconds: 10 },
      (_a, ctx) =>
        new Promise((resolve) => {
          ctx.signal.addEventListener('abort', () => {
            expect(ctx.signal.reason).toBeInstanceOf(SoftTimeLimitExceeded);
            resolve('soft limit');
          });
        }),
    );
    const id = await j.enqueue('sample.soft', [30]);
    await j.start();
    await until(finished(id));
    expect(await result(id)).toBe('soft limit');
  });

  it('test_a_task_that_ignores_nothing_fails_at_the_soft_limit', async () => {
    const j = make();
    j.defineTask(
      {
        name: 'sample.sleeps',
        queue: 'quick',
        softTimeLimitSeconds: 1,
        timeLimitSeconds: 10,
        ...hook,
      },
      (_a, ctx) =>
        new Promise((_resolve, reject) =>
          ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason)),
        ),
    );
    const id = await j.enqueue('sample.sleeps', [30]);
    await j.start();
    await until(finished(id));
    const r = await row(id);
    expect([r.status, await result(id)]).toEqual([
      'failed',
      { status: 'failed', reason: 'timeout' },
    ]);
  });

  it('a task that throws its own SoftTimeLimitExceeded is a timeout, not an error', async () => {
    const j = make();
    j.defineTask({ name: 'x', queue: 'quick', ...hook }, async () => {
      throw new SoftTimeLimitExceeded();
    });
    const id = await j.enqueue('x', []);
    await j.runPending();
    expect(await result(id)).toEqual({ status: 'failed', reason: 'timeout' });
  });

  it('a running worker is stopped when the soft limit aborts the task signal', async () => {
    const j = make();
    j.defineTask(
      {
        name: 'sample.worker_soft',
        queue: 'quick',
        softTimeLimitSeconds: 1,
        timeLimitSeconds: 20,
        ...hook,
      },
      async (_a, ctx) => ctx.runIn('pipeline', { op: 'sleep', ms: 60_000 }),
    );
    const id = await j.enqueue('sample.worker_soft', []);
    const started = Date.now();
    await j.start();
    await until(finished(id));
    expect(await result(id)).toEqual({ status: 'failed', reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(15_000);
  });
});

describe('memory and crashes', () => {
  it('test_a_task_past_the_memory_limit_is_killed', async () => {
    const j = make({ memoryLimits: { quick: 250 * 2 ** 20 } });
    j.defineTask(
      {
        name: 'sample.hog',
        queue: 'quick',
        softTimeLimitSeconds: 30,
        timeLimitSeconds: 60,
        ...hook,
      },
      async ([mb], ctx) => ctx.runIn('pipeline', { op: 'hog', megabytes: mb }),
    );
    const id = await j.enqueue('sample.hog', [400]);
    await j.start();
    await until(finished(id));
    expect([(await row(id)).status, await result(id)]).toEqual([
      'failed',
      { status: 'failed', reason: 'memory' },
    ]);
  });

  it('test_the_worker_after_a_kill_serves_the_next_task', async () => {
    const j = make({ memoryLimits: { quick: 250 * 2 ** 20 } });
    j.defineTask({ name: 'sample.hog', queue: 'quick', ...hook }, async ([mb], ctx) =>
      ctx.runIn('pipeline', { op: 'hog', megabytes: mb }),
    );
    j.defineTask({ name: 'sample.double', queue: 'quick' }, async ([v], ctx) =>
      ctx.runIn('pipeline', { op: 'echo', value: (v as number) * 2 }),
    );
    const hog = await j.enqueue('sample.hog', [400]);
    const after = await j.enqueue('sample.double', [5]);
    await j.start();
    await until(async () => (await finished(hog)()) && (await finished(after)()));
    expect(await result(after)).toBe(10);
  });

  it(
    'test_a_worker_that_dies_is_replaced_and_the_task_tried_again_then_failed',
    async () => {
      const j = make();
      j.defineTask({ name: 'sample.dies', queue: 'quick' }, async (_a, ctx) =>
        ctx.runIn('pipeline', { op: 'die' }),
      );
      const id = await j.enqueue('sample.dies', []);
      await j.start();
      await until(finished(id), limit(40_000));
      const r = await row(id);
      expect([r.status, r.crashes]).toEqual(['failed', MAX_CRASHES]);
      expect((await result(id)).error).toBe('crashed');
    },
    limit(45_000),
  );

  it('a killed worker is recovered: the task runs again and finishes (the killed-worker recovery test)', async () => {
    const j = make();
    const seen: number[] = [];
    j.defineTask({ name: 'sample.dies_once', queue: 'quick' }, async (_a, ctx) => {
      seen.push(ctx.retries);
      return ctx.runIn(
        'pipeline',
        ctx.retries === 0 ? { op: 'die' } : { op: 'echo', value: 'second life' },
      );
    });
    const id = await j.enqueue('sample.dies_once', []);
    await j.start();
    await until(finished(id));
    const r = await row(id);
    expect([r.status, r.crashes, await result(id)]).toEqual(['done', 1, 'second life']);
    expect(seen).toEqual([0, 1]);
  });

  it('a worker kill counts even when the body catches the error (its process would have died)', async () => {
    const j = make();
    j.defineTask({ name: 'sample.catches', queue: 'quick', ...hook }, async (_a, ctx) => {
      try {
        return await ctx.runIn(
          'pipeline',
          ctx.retries < 1 ? { op: 'die' } : { op: 'echo', value: 'fine' },
        );
      } catch (error) {
        expect(error).toBeInstanceOf(ProcError);
        return 'handled';
      }
    });
    const id = await j.enqueue('sample.catches', []);
    await j.start();
    await until(finished(id));
    const r = await row(id);
    expect([r.crashes, await result(id)]).toEqual([1, 'fine']);
  });

  it('a best-effort worker that is killed leaves the body its outcome', async () => {
    const j = make();
    j.defineTask({ name: 'sample.best_effort', queue: 'quick', ...hook }, async (_a, ctx) => {
      try {
        await ctx.runIn('pipeline', { op: 'die' }, { bestEffort: true });
      } catch (error) {
        expect(error).toBeInstanceOf(ProcError);
      }
      return 'kept';
    });
    const id = await j.enqueue('sample.best_effort', []);
    await j.start();
    await until(finished(id));
    const r = await row(id);
    expect([r.status, r.crashes, await result(id)]).toEqual(['done', 0, 'kept']);
  });
});

describe('recovery', () => {
  const running = async (fields: Record<string, unknown> = {}) => {
    const id = 'f'.repeat(32);
    await db
      .insertInto('taskqueue_queuedtask')
      .values({
        id,
        name: 'sample.double',
        queue: 'quick',
        args: '[4]',
        kwargs: '{}',
        status: 'running',
        run_at: toDbDate(new Date()),
        soft_time_limit: 10,
        time_limit: 20,
        retries: 0,
        crashes: 0,
        kill_reason: '',
        group: null,
        callback: null,
        result: null,
        created_at: toDbDate(new Date()),
        started_at: toDbDate(new Date()),
        finished_at: null,
        cancel_requested_at: null,
        ...fields,
      })
      .execute();
    return id;
  };

  it('test_a_task_left_running_is_queued_again', async () => {
    const id = await running();
    expect(await make().internals.recover()).toBe(1);
    const r = await row(id);
    expect([r.status, r.crashes, r.kill_reason]).toEqual(['queued', 1, '']);
  });

  it('test_after_enough_crashes_it_is_not_run_again', async () => {
    const id = await running({ crashes: MAX_CRASHES - 1 });
    await make().internals.recover();
    const r = await row(id);
    expect([r.status, r.kill_reason]).toEqual(['queued', 'crashed']);
  });

  it('test_the_restarted_task_runs', async () => {
    const id = await running();
    const j = make();
    j.defineTask<[number], number>({ name: 'sample.double', queue: 'quick' }, async ([v]) => v * 2);
    await j.start(); // recovers, then runs
    await until(finished(id));
    expect(await result(id)).toBe(8);
  });

  it('a task recovered past its crashes is recorded as failed through its hook, not run', async () => {
    const id = await running({ crashes: MAX_CRASHES - 1 });
    const j = make();
    let ran = false;
    j.defineTask({ name: 'sample.double', queue: 'quick', ...hook }, async () => {
      ran = true;
      return 1;
    });
    await j.start();
    await until(finished(id));
    expect([ran, await result(id)]).toEqual([false, { status: 'failed', reason: 'crashed' }]);
  });

  it('test_a_quit_does_not_count_as_a_crash', async () => {
    const j = make();
    j.defineTask({ name: 'sample.double', queue: 'quick' }, () => new Promise<never>(() => {}));
    const id = await j.enqueue('sample.double', [1]);
    await j.start();
    await until(async () => (await row(id)).status === 'running');
    await j.stop();
    const r = await row(id);
    expect([r.status, r.crashes, r.kill_reason]).toEqual(['queued', 0, '']);
  });

  it('a body that stops itself on the quit goes back on the queue too', async () => {
    const j = make();
    j.defineTask(
      { name: 'sample.double', queue: 'quick' },
      (_a, ctx) =>
        new Promise((_resolve, reject) =>
          ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason)),
        ),
    );
    const id = await j.enqueue('sample.double', [1]);
    await j.start();
    await until(async () => (await row(id)).status === 'running');
    await j.stop();
    expect([(await row(id)).status, (await row(id)).crashes]).toEqual(['queued', 0]);
  });
});

describe('schedules and the pipeline limits', () => {
  it('test_scheduled_tasks_are_queued_once_and_not_while_one_waits', async () => {
    const j = make({ schedules: { 'images.purge_deleted_images': 3600 } });
    await j.internals.schedule(0);
    await j.internals.schedule(10); // not due yet
    await j.internals.schedule(3601_000); // due again, but one waits
    const rows = await db
      .selectFrom('taskqueue_queuedtask')
      .selectAll()
      .where('name', '=', 'images.purge_deleted_images')
      .execute();
    expect(rows).toHaveLength(1);
    expect([rows[0]!.queue, rows[0]!.soft_time_limit, rows[0]!.time_limit]).toEqual([
      'quick',
      90,
      120,
    ]);
  });

  it('A-J06: test_the_default_schedules_are_the_purge_and_a_module_names_its_own (the backup is the sidecar timer)', () => {
    expect(Object.keys(SCHEDULES)).toEqual(['images.purge_deleted_images']);
  });

  it('queues a task that names its own schedule, unless the schedules were fixed by the caller', async () => {
    const own = { name: 'x.own', queue: 'quick', everySeconds: 600 } as const;
    const waiting = async (name: string) =>
      (await db.selectFrom('taskqueue_queuedtask').select('id').where('name', '=', name).execute())
        .length;
    const free = make({ schedules: undefined });
    free.defineTask(own, async () => null);
    await free.internals.schedule(0);
    expect(await waiting('x.own')).toBe(1);
    expect(await waiting('images.purge_deleted_images')).toBe(1);
    await free.stop();
    await db.deleteFrom('taskqueue_queuedtask').execute();
    const fixed = make({ schedules: {} });
    fixed.defineTask(own, async () => null);
    await fixed.internals.schedule(0);
    expect(await waiting('x.own')).toBe(0);
  });

  it('test_the_pipeline_queue_has_its_own_memory_limit', () => {
    expect(MEMORY_LIMITS.pipeline).toBeGreaterThan(MEMORY_LIMITS.quick);
    expect(MEMORY_LIMITS.quick).toBe(2 * 1024 ** 3);
    expect(MEMORY_LIMITS.pipeline).toBe(8 * 1024 ** 3);
  });

  it('A-J07: a worker is capped at min(its queue ceiling, half the machine / its slots)', () => {
    const gib = 1024 ** 3;
    const slots = { quick: 1, pipeline: 2 };
    expect(workerMemoryCaps(slots, 16 * gib)).toEqual({ quick: 2 * gib, pipeline: 4 * gib });
    expect(workerMemoryCaps(slots, 64 * gib).pipeline).toBe(8 * gib);
    expect(workerMemoryCaps({ ...slots, pipeline: 4 }, 16 * gib).pipeline).toBe(2 * gib);
    expect(workerMemoryCaps(slots, 2 * gib)).toEqual({ quick: gib, pipeline: gib / 2 });
    // a queue with a ceiling of its own
    const ceilings = { ...MEMORY_LIMITS, sketches: 3 * gib };
    const more = { ...slots, sketches: 2 };
    expect(workerMemoryCaps(more, 64 * gib, ceilings).sketches).toBe(3 * gib);
    expect(workerMemoryCaps(more, 8 * gib, ceilings).sketches).toBe(2 * gib);
  });

  it('a task sees its queue cap as ctx.memoryBytes, and a worker call gets it', async () => {
    const seen: number[] = [];
    const j = make({
      runIn: (async (_k: string, _p: unknown, l: RunLimits) =>
        void seen.push(l.memoryBytes)) as unknown as RunIn,
      memoryLimits: { pipeline: 321 * 2 ** 20 },
    });
    j.defineTask({ name: 'm', queue: 'pipeline' }, async (_a, ctx) => {
      await ctx.runIn('pipeline', {});
      return ctx.memoryBytes;
    });
    const id = await j.enqueue('m', []);
    await j.runPending();
    expect([await result(id), seen]).toEqual([321 * 2 ** 20, [321 * 2 ** 20]]);
  });

  it('A-J07: pipeline slots follow the machine memory, one per 8 GiB, 1 to 4', () => {
    const gib = 1024 ** 3;
    expect([4, 8, 16, 32, 64, 128].map((g) => pipelineSlots(g * gib))).toEqual([1, 1, 2, 4, 4, 4]);
    expect(pipelineSlots()).toBeGreaterThanOrEqual(1);
  });

  it('tasks of the pipeline queue run side by side up to its slots, and quick has its own', async () => {
    const j = make({ slots: { pipeline: 2 } });
    let live = 0;
    let most = 0;
    const gate = { open: false };
    j.defineTask({ name: 'p', queue: 'pipeline' }, async () => {
      live += 1;
      most = Math.max(most, live);
      await until(() => gate.open);
      live -= 1;
      return null;
    });
    j.defineTask({ name: 'q', queue: 'quick' }, async () => 'quick done');
    const ids = [await j.enqueue('p', []), await j.enqueue('p', []), await j.enqueue('p', [])];
    const quick = await j.enqueue('q', []);
    await j.start();
    await until(finished(quick)); // thumbnails never wait behind a batch
    await until(() => most === 2);
    gate.open = true;
    await until(async () => (await Promise.all(ids.map((i) => finished(i)()))).every(Boolean));
    expect(most).toBe(2);
  });

  it('a busy tick is logged and the next one goes on', async () => {
    const lines: string[] = [];
    const j = make({ log: (l) => lines.push(l) });
    j.defineTask({ name: 'sample.double', queue: 'quick' }, async () => 1);
    // the hourly cleanup is the first thing a tick does: make it fail once
    const original = db.deleteFrom.bind(db);
    let broken = true;
    (db as unknown as { deleteFrom: unknown }).deleteFrom = (...args: unknown[]) => {
      if (broken) {
        broken = false;
        throw new Error('database is locked');
      }
      return (original as (...a: unknown[]) => unknown)(...args);
    };
    const id = await j.enqueue('sample.double', []);
    await j.start();
    await until(finished(id));
    expect(lines.some((l) => l.includes('Supervisor tick failed'))).toBe(true);
  });
});

describe('a queue beside the two', () => {
  const sketches = { name: 'sketches', slots: 1, memoryBytes: 77 * 2 ** 20 };

  it('runs its own tasks in its own slots, beside the others, one at a time', async () => {
    const j = make({ queues: [sketches], slots: { pipeline: 1 } });
    const gate = { open: false };
    const live = { sketches: 0, pipeline: 0 };
    let most = 0;
    for (const queue of ['sketches', 'pipeline'] as const)
      j.defineTask({ name: `${queue}.draw`, queue }, async () => {
        live[queue] += 1;
        most = Math.max(most, live.sketches);
        await until(() => gate.open);
        live[queue] -= 1;
        return queue;
      });
    const ids = [
      await j.enqueue('sketches.draw', []),
      await j.enqueue('sketches.draw', []),
      await j.enqueue('pipeline.draw', []),
    ];
    expect((await row(ids[0]!)).queue).toBe('sketches');
    await j.start();
    await until(() => live.sketches === 1 && live.pipeline === 1);
    gate.open = true;
    await until(async () => (await Promise.all(ids.map((i) => finished(i)()))).every(Boolean));
    expect(most).toBe(1);
    expect(await Promise.all(ids.map(result))).toEqual(['sketches', 'sketches', 'pipeline']);
  });

  it('its worker gets its own memory cap, or the one the caller gives; its slots too', async () => {
    const seen: number[] = [];
    const runIn = (async (_k: string, _p: unknown, l: RunLimits) =>
      void seen.push(l.memoryBytes)) as unknown as RunIn;
    for (const memoryLimits of [undefined, { quick: 1 }, { sketches: 5 * 2 ** 20 }]) {
      const j = make({ queues: [sketches], runIn, memoryLimits });
      j.defineTask({ name: 'draw', queue: 'sketches' }, async (_a, ctx) => {
        await ctx.runIn('pipeline', {});
        return ctx.memoryBytes;
      });
      const id = await j.enqueue('draw', []);
      // no queue named: every queue is looked at
      expect(await j.runPending()).toBe(1);
      expect(await result(id)).toBe(seen.at(-1));
    }
    expect(seen).toEqual([77 * 2 ** 20, 77 * 2 ** 20, 5 * 2 ** 20]);
  });

  it('a queue named twice is refused, and so is a task of a queue nobody named', () => {
    expect(() => make({ queues: [sketches, sketches] })).toThrow('a queue is named twice');
    expect(() => make({ queues: [{ ...sketches, name: 'quick' }] })).toThrow('named twice');
    expect(() => make().defineTask({ name: 'draw', queue: 'sketches' }, async () => null)).toThrow(
      'unknown queue sketches',
    );
  });
});

describe('cancel', () => {
  const stamp = (id: string, at: Date) =>
    db
      .updateTable('taskqueue_queuedtask')
      .set({ cancel_requested_at: toDbDate(at) })
      .where('id', '=', id)
      .execute();

  it('test_a_cancelled_task_that_does_not_stop_has_its_worker_killed', async () => {
    const j = make();
    // the cancel's grace passed an hour ago and the body ignores its signal
    j.defineTask(
      {
        name: 'sample.sleeps',
        queue: 'quick',
        softTimeLimitSeconds: 100,
        timeLimitSeconds: 100,
        ...hook,
      },
      () => new Promise<never>(() => {}),
    );
    const id = await j.enqueue('sample.sleeps', [60]);
    await stamp(id, new Date(Date.now() - 3600_000));
    const started = Date.now();
    await j.start();
    await until(finished(id));
    expect([(await row(id)).status, await result(id)]).toEqual([
      'failed',
      { status: 'failed', reason: 'cancelled' },
    ]);
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it('test_a_cancel_inside_the_grace_period_is_left_to_the_task', async () => {
    const j = make();
    j.defineTask<[number], number>({ name: 'sample.double', queue: 'quick' }, async ([v]) => v * 2);
    const id = await j.enqueue('sample.double', [4]);
    await stamp(id, new Date());
    await j.start();
    await until(finished(id));
    expect(await result(id)).toBe(8);
  });

  it('A-J05: a cancel aborts the signal with TaskCancelled, and a body that stops on it is recorded as cancelled', async () => {
    const j = make();
    j.defineTask(
      { name: 'sample.stops', queue: 'quick', ...hook },
      (_a, ctx) =>
        new Promise((_resolve, reject) =>
          ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason)),
        ),
    );
    const id = await j.enqueue('sample.stops', []);
    await j.start();
    await until(async () => (await row(id)).status === 'running');
    expect(await j.requestCancel('sample.stops', '0')).toBe(0); // first argument must match
    await db
      .updateTable('taskqueue_queuedtask')
      .set({ args: '["job-1"]' })
      .where('id', '=', id)
      .execute();
    expect(await j.requestCancel('sample.stops', 'job-1')).toBe(1);
    await until(finished(id));
    expect(await result(id)).toEqual({ status: 'failed', reason: 'cancelled' });
  });

  it('a body that handles TaskCancelled itself finishes normally (the job cancel path)', async () => {
    const j = make();
    j.defineTask(
      { name: 'sample.cleans_up', queue: 'quick' },
      (_a, ctx) =>
        new Promise((resolve) =>
          ctx.signal.addEventListener('abort', () =>
            resolve(ctx.signal.reason instanceof TaskCancelled ? 'cleaned up' : 'other'),
          ),
        ),
    );
    const id = await j.enqueue('sample.cleans_up', []);
    await j.start();
    await until(async () => (await row(id)).status === 'running');
    await j.cancel(id);
    await until(finished(id));
    expect([(await row(id)).status, await result(id)]).toEqual(['done', 'cleaned up']);
  });

  // `sleep` never looks at its cancel, so the host kills the worker 3 s after the abort: the kill is the cancel's (or the
  // quit's), not a time limit's.
  let up = false;
  const deaf = (j: Jobs, body?: (run: Promise<unknown>) => Promise<unknown>) => {
    up = false;
    j.defineTask({ name: 'sample.deaf_worker', queue: 'quick', ...hook }, async (_a, ctx) => {
      const run = ctx.runIn(
        'pipeline',
        { op: 'sleep', ms: 60_000 },
        { onProgress: () => void (up = true) },
      );
      return body ? body(run) : run;
    });
  };

  /** The worker is at work: an abort before that starts none, and there is nothing to kill. */
  const working = () => until(() => up);

  it('a worker killed because its task was cancelled is recorded as cancelled, not as a timeout', async () => {
    const j = make();
    deaf(j);
    const id = await j.enqueue('sample.deaf_worker', []);
    await j.start();
    await working();
    await j.cancel(id);
    await until(finished(id));
    expect(await result(id)).toEqual({ status: 'failed', reason: 'cancelled' });
  });

  it('a body that handles the cancel finishes normally when its worker had to be killed', async () => {
    const j = make();
    deaf(j, (run) => run.catch(() => 'cleaned up'));
    const id = await j.enqueue('sample.deaf_worker', []);
    await j.start();
    await working();
    await j.cancel(id);
    await until(finished(id));
    expect([(await row(id)).status, await result(id)]).toEqual(['done', 'cleaned up']);
  });

  it('a worker killed because the app is quitting puts its task back on the queue, not counted as a crash', async () => {
    const j = make();
    deaf(j);
    const id = await j.enqueue('sample.deaf_worker', []);
    await j.start();
    await working();
    await j.stop();
    const r = await row(id);
    expect([r.status, r.crashes, r.result]).toEqual(['queued', 0, null]);
  });

  it('test_the_cancel_check_asks_the_database_at_most_once_a_second', async () => {
    const j = make();
    j.defineTask(
      { name: 'sample.ignores', queue: 'quick' },
      (_a, ctx) =>
        new Promise((resolve) => ctx.signal.addEventListener('abort', () => resolve('aborted'))),
    );
    const id = await j.enqueue('sample.ignores', []);
    await j.start();
    await until(async () => (await row(id)).status === 'running');
    await new Promise((resolve) => setTimeout(resolve, 1100)); // a first look has been made
    await stamp(id, new Date());
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect((await row(id)).status).toBe('running'); // not looked at again yet
    await until(finished(id), limit(5000)); // the next look, within a second, sees it
    expect(await result(id)).toBe('aborted');
  });
});
