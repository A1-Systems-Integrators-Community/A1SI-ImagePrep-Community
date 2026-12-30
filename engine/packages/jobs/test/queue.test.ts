// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The queue in one process, with no
// supervisor and no worker children: queueing, claiming, retries, failure hooks, groups.
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate, openDatabase, toDbDate, tx, type Db } from '@imageprep/db';
import {
  createJobs,
  Retry,
  microsAfter,
  type JobEnqueueOptions,
  type Jobs,
  type JobsInternals,
} from '../src/index.js';
import { limit } from '../../../test/machine.mjs';

let db: Db;
let jobs: Jobs & { internals: JobsInternals };
let calls: number[];

const row = (id: string) =>
  db.selectFrom('taskqueue_queuedtask').selectAll().where('id', '=', id).executeTakeFirstOrThrow();
const rows = (name: string) =>
  db.selectFrom('taskqueue_queuedtask').selectAll().where('name', '=', name).execute();

beforeEach(async () => {
  db = await openDatabase({ path: ':memory:' });
  migrate(db);
  jobs = createJobs({ db, schedules: {} }) as Jobs & { internals: JobsInternals };
  calls = [];
  // Sample tasks
  jobs.defineTask<[number], number>(
    { name: 'sample.double', queue: 'quick' },
    async ([v]) => v * 2,
  );
  jobs.defineTask<[number], { retries: number }>(
    {
      name: 'sample.flaky',
      queue: 'quick',
      maxRetries: 2,
      retryDelaySeconds: 0,
      retryOn: (e) => (e as { code?: string }).code === 'EIO',
    },
    async ([failTimes], ctx) => {
      calls.push(ctx.retries);
      if (ctx.retries < failTimes) throw Object.assign(new Error('not yet'), { code: 'EIO' });
      return { retries: ctx.retries };
    },
  );
  jobs.defineTask<[], string>({ name: 'sample.asks_to_retry', queue: 'quick' }, async (_a, ctx) => {
    if (ctx.retries === 0) throw new Retry(0);
    return 'second run';
  });
  jobs.defineTask<[], never>(
    {
      name: 'sample.raises',
      queue: 'quick',
      onFailure: (reason) => ({ status: 'failed', reason }),
    },
    async () => {
      throw new Error('boom');
    },
  );
  jobs.defineTask<[], never>({ name: 'sample.unrecorded', queue: 'quick' }, async () => {
    throw new Error('boom');
  });
  jobs.defineTask<[number], unknown>(
    {
      name: 'sample.member',
      queue: 'pipeline',
      onFailure: (reason, args) => ({ status: 'failed', value: args[0], reason }),
    },
    async ([value]) => {
      if (value < 0) throw new RangeError('negative');
      return { status: 'success', value };
    },
  );
  jobs.defineTask<[{ status: string; value: number }[]], unknown>(
    { name: 'sample.total', queue: 'pipeline' },
    async ([results], ctx) => ({
      label: ctx.kwargs.label,
      values: results.map((r) => r.value).sort((a, b) => a - b),
      failed: results.filter((r) => r.status === 'failed').length,
    }),
  );
  jobs.defineTask<[number], string>(
    {
      name: 'sample.sleeps',
      queue: 'quick',
      softTimeLimitSeconds: 1,
      timeLimitSeconds: 4,
      onFailure: (reason) => ({ status: 'failed', reason }),
    },
    async () => 'slept',
  );
});

afterEach(async () => {
  await db.destroy();
});

describe('test_runner.py', () => {
  it('test_a_task_runs_once_and_keeps_its_result', async () => {
    const id = await jobs.enqueue('sample.double', [21]);
    expect(await jobs.runPending()).toBe(1);
    const r = await row(id);
    expect([r.status, JSON.parse(r.result!), r.queue, JSON.parse(r.args)]).toEqual([
      'done',
      42,
      'quick',
      [21],
    ]);
    expect(await jobs.runPending()).toBe(0);
  });

  it('test_a_task_waits_for_its_countdown', async () => {
    await jobs.enqueue('sample.double', [1], { countdownSeconds: 60 });
    expect(await jobs.runPending()).toBe(0);
    const [r] = await rows('sample.double');
    expect(new Date(`${r!.run_at.replace(' ', 'T')}Z`).getTime()).toBeGreaterThan(
      Date.now() + 50_000,
    );
  });

  it('test_only_the_queues_asked_for_are_claimed', async () => {
    await jobs.enqueue('sample.double', [1]);
    expect(await jobs.internals.claim(['pipeline'])).toBeNull();
    expect(await jobs.internals.claim(['quick'])).not.toBeNull();
  });

  it('test_two_claims_never_get_one_task', async () => {
    await jobs.enqueue('sample.double', [1]);
    expect(await jobs.internals.claim(['quick'])).not.toBeNull();
    expect(await jobs.internals.claim(['quick'])).toBeNull();
    // and under a race: two claims at once still share nothing
    await jobs.enqueue('sample.double', [2]);
    const both = await Promise.all([
      jobs.internals.claim(['quick']),
      jobs.internals.claim(['quick']),
    ]);
    expect(both.filter((r) => r !== null)).toHaveLength(1);
  });

  it('test_oldest_first', async () => {
    const first = await jobs.enqueue('sample.double', [1]);
    const second = await jobs.enqueue('sample.double', [2]);
    expect((await jobs.internals.claim(['quick']))?.id).toBe(first);
    expect((await jobs.internals.claim(['quick']))?.id).toBe(second);
  });

  it('test_a_listed_exception_is_retried_up_to_max_retries', async () => {
    const id = await jobs.enqueue('sample.flaky', [2]);
    await jobs.runPending();
    const r = await row(id);
    expect([r.status, JSON.parse(r.result!), r.retries]).toEqual(['done', { retries: 2 }, 2]);
    expect(calls).toEqual([0, 1, 2]);
  });

  it('test_past_max_retries_it_fails', async () => {
    const id = await jobs.enqueue('sample.flaky', [5]);
    await jobs.runPending();
    const r = await row(id);
    expect([r.status, r.retries]).toEqual(['failed', 2]);
    expect(JSON.parse(r.result!)).toEqual({ status: 'failed', error: 'not yet' });
  });

  it('test_a_task_can_ask_to_run_again', async () => {
    const id = await jobs.enqueue('sample.asks_to_retry', []);
    await jobs.runPending();
    expect(JSON.parse((await row(id)).result!)).toBe('second run');
  });

  it('test_a_failure_is_recorded_through_the_tasks_hook', async () => {
    const id = await jobs.enqueue('sample.raises', []);
    await jobs.runPending();
    const r = await row(id);
    expect([r.status, JSON.parse(r.result!)]).toEqual([
      'failed',
      { status: 'failed', reason: 'error' },
    ]);
  });

  it('test_a_failure_without_a_hook_still_records_it', async () => {
    const id = await jobs.enqueue('sample.unrecorded', []);
    await jobs.runPending();
    const r = await row(id);
    expect([r.status, JSON.parse(r.result!)]).toEqual([
      'failed',
      { status: 'failed', error: 'boom' },
    ]);
  });

  it('test_a_task_killed_by_a_limit_runs_no_more_and_the_hook_says_why', async () => {
    const id = await jobs.enqueue('sample.sleeps', [60]);
    const claimed = await jobs.internals.claim(['quick']);
    await db
      .updateTable('taskqueue_queuedtask')
      .set({ status: 'queued', kill_reason: 'timeout' })
      .where('id', '=', claimed!.id)
      .execute();
    await jobs.runPending();
    const r = await row(id);
    expect([r.status, JSON.parse(r.result!)]).toEqual([
      'failed',
      { status: 'failed', reason: 'timeout' },
    ]);
  });

  it('test_an_unknown_task_fails', async () => {
    const id = await jobs.enqueue('nobody.knows', []);
    await jobs.runPending();
    expect((await row(id)).status).toBe('failed');
  });

  it('test_a_queue_name_that_does_not_exist_is_refused', () => {
    expect(() =>
      jobs.defineTask({ name: 'sample.bad', queue: 'nowhere' as never }, async () => 1),
    ).toThrow('unknown queue');
  });

  it('a task name taken twice is refused, and the first keeps it', async () => {
    const define = (queue: 'quick' | 'pipeline') => () =>
      jobs.defineTask({ name: 'sample.once', queue }, async () => queue);
    expect(define('quick')).not.toThrow();
    expect(define('pipeline')).toThrow('the task sample.once is defined twice');
    const id = await jobs.enqueue('sample.once', []);
    await jobs.runPending();
    expect(await row(id)).toMatchObject({ queue: 'quick', result: '"quick"' });
  });

  it('a task that is already running or finished is not run again', async () => {
    const id = await jobs.enqueue('sample.double', [1]);
    await jobs.runPending();
    await jobs.runPending();
    expect((await row(id)).status).toBe('done');
    expect(await rows('sample.double')).toHaveLength(1);
  });

  it('an unregistered name is queued on quick with the default limits and logs once', async () => {
    const lines: string[] = [];
    const other = createJobs({ db, schedules: {}, log: (l) => lines.push(l) });
    const id = await other.enqueue('later.registered', []);
    await other.enqueue('later.registered', []);
    const r = await row(id);
    expect([r.queue, r.soft_time_limit, r.time_limit]).toEqual(['quick', 90, 120]);
    expect(lines.filter((l) => l.includes('later.registered'))).toHaveLength(1);
  });

  it('a task takes its own limits unless the call gives others', async () => {
    const a = await jobs.enqueue('sample.sleeps', [1]);
    const b = await jobs.enqueue('sample.sleeps', [1], { limits: { soft: 500, hard: 600 } });
    expect([(await row(a)).soft_time_limit, (await row(a)).time_limit]).toEqual([1, 4]);
    expect([(await row(b)).soft_time_limit, (await row(b)).time_limit]).toEqual([500, 600]);
  });

  it('refuses arguments that are not a list', async () => {
    await expect(jobs.enqueue('sample.double', { a: 1 } as never)).rejects.toThrow(TypeError);
  });

  it('delay on a handle queues the same row', async () => {
    const handle = jobs.defineTask<[number], number>(
      { name: 'sample.again', queue: 'quick' },
      async ([v]) => v,
    );
    const id = await handle.delay([5], { kwargs: { a: 1 } });
    const r = await row(id);
    expect([r.name, JSON.parse(r.args), JSON.parse(r.kwargs)]).toEqual([
      'sample.again',
      [5],
      { a: 1 },
    ]);
  });

  it('a task queued in a caller transaction commits and rolls back with it', async () => {
    await expect(
      tx(db, async (trx) => {
        await jobs.enqueue('sample.double', [1], { db: trx } satisfies JobEnqueueOptions);
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    expect(await rows('sample.double')).toHaveLength(0);
    await tx(db, (trx) => jobs.enqueue('sample.double', [1], { db: trx }));
    expect(await rows('sample.double')).toHaveLength(1);
  });
});

describe('groups', () => {
  it('the callback gets every result after the last member', async () => {
    await jobs.enqueueGroup('sample.member', [[3], [1], [2]], {
      name: 'sample.total',
      kwargs: { label: 'sum' },
    });
    for (let i = 0; i < 3; i++) {
      expect(await jobs.runPending(['pipeline'], 1)).toBe(1);
      // the callback is queued only after the last of the three
      expect(await rows('sample.total')).toHaveLength(i === 2 ? 1 : 0);
    }
    await jobs.runPending(['pipeline']);
    const totals = await rows('sample.total');
    expect(totals).toHaveLength(1);
    expect(JSON.parse(totals[0]!.result!)).toEqual({ label: 'sum', values: [1, 2, 3], failed: 0 });
  });

  it('a failed member still ends the group', async () => {
    await jobs.enqueueGroup('sample.member', [[1], [-1]], {
      name: 'sample.total',
      kwargs: { label: 'x' },
    });
    await jobs.runPending();
    const [total] = await rows('sample.total');
    const result = JSON.parse(total!.result!);
    expect([result.failed, result.values]).toEqual([1, [-1, 1]]);
  });

  it('the callback waits while a member is unfinished', async () => {
    await jobs.enqueueGroup('sample.member', [[1], [2]], { name: 'sample.total' });
    await jobs.runPending(['pipeline'], 1);
    expect(await rows('sample.total')).toHaveLength(0);
  });

  it('two groups do not mix', async () => {
    await jobs.enqueueGroup('sample.member', [[1]], {
      name: 'sample.total',
      kwargs: { label: 'a' },
    });
    await jobs.enqueueGroup('sample.member', [[2]], {
      name: 'sample.total',
      kwargs: { label: 'b' },
    });
    await jobs.runPending();
    const results = Object.fromEntries(
      (await rows('sample.total')).map((t) => {
        const r = JSON.parse(t.result!);
        return [r.label, r.values];
      }),
    );
    expect(results).toEqual({ a: [1], b: [2] });
  });

  it('results come back in the order the calls were given', async () => {
    const order = [5, 3, 9, 1, 7];
    jobs.defineTask<[{ value: number }[]], number[]>(
      { name: 'sample.keeps_order', queue: 'pipeline' },
      async ([results]) => results.map((r) => r.value),
    );
    await jobs.enqueueGroup(
      'sample.member',
      order.map((v) => [v]),
      { name: 'sample.keeps_order' },
    );
    await jobs.runPending();
    const [done] = await rows('sample.keeps_order');
    expect(JSON.parse(done!.result!)).toEqual(order);
  });

  it(
    'a group of thousands keeps one distinct, increasing stamp per call (no clamp past 1,000) and no statement binds over 900 parameters',
    async () => {
      const calls = Array.from({ length: 2500 }, (_, i) => [i]);
      const stamps = calls.map((_c, i) => microsAfter(Date.UTC(2026, 11, 1), i));
      expect(new Set(stamps).size).toBe(2500);
      expect([...stamps].sort()).toEqual(stamps);
      jobs.defineTask<[number], number>(
        { name: 'sample.index', queue: 'pipeline' },
        async ([v]) => v,
      );
      jobs.defineTask<[number[]], number[]>(
        { name: 'sample.all', queue: 'quick' },
        async ([r]) => r,
      );
      // atomic: a failure in the last chunk leaves none of the group behind
      const failing = createJobs({ db, schedules: {} });
      const broken = Object.assign(
        Array.from({ length: 450 }, (_, i) => [i]),
        {},
      );
      await expect(
        tx(db, async (trx) => {
          await failing.enqueueGroup('sample.index', broken, { name: 'sample.all' }, { db: trx });
          throw new Error('roll back');
        }),
      ).rejects.toThrow('roll back');
      expect(await rows('sample.index')).toHaveLength(0);
      let most = 0;
      const original = DatabaseSync.prototype.prepare;
      DatabaseSync.prototype.prepare = function (this: DatabaseSync, sql: string) {
        most = Math.max(most, sql.split('?').length - 1);
        return original.call(this, sql);
      } as typeof original;
      try {
        await jobs.enqueueGroup('sample.index', calls, { name: 'sample.all' });
      } finally {
        DatabaseSync.prototype.prepare = original;
      }
      // 20 columns a row: 45 rows a statement keeps every statement under 900 parameters (old builds stop at 999)
      expect(most).toBeLessThanOrEqual(900);
      expect(most).toBeGreaterThan(500);
      await jobs.runPending(undefined, 5000);
      const [done] = await rows('sample.all');
      expect(JSON.parse(done!.result!)).toEqual(calls.map((c) => c[0]));
    },
    limit(60_000),
  );

  it('an empty group queues nothing', async () => {
    await jobs.enqueueGroup('sample.member', [], { name: 'sample.total' });
    expect(await rows('sample.member')).toHaveLength(0);
  });

  it('a finish that lost the race records nothing and queues no callback', async () => {
    await jobs.enqueueGroup('sample.member', [[1]], { name: 'sample.total' });
    const claimed = await jobs.internals.claim(['pipeline']);
    expect(await jobs.internals.finish(claimed!, 'done', { status: 'success', value: 1 })).toBe(
      true,
    );
    expect(await jobs.internals.finish(claimed!, 'failed', null)).toBe(false);
    expect(await rows('sample.total')).toHaveLength(1);
  });
});

describe('cancel and the plain-name API', () => {
  it('a queued row is recorded as cancelled when it is claimed, through its hook', async () => {
    const id = await jobs.enqueue('sample.raises', []);
    expect(await jobs.cancel(id)).toBe(true);
    await jobs.runPending();
    expect(JSON.parse((await row(id)).result!)).toEqual({ status: 'failed', reason: 'cancelled' });
  });

  it('cancelling a running row stamps it; a finished or unknown one answers false', async () => {
    const id = await jobs.enqueue('sample.double', [1]);
    await jobs.internals.claim(['quick']);
    expect(await jobs.cancel(id)).toBe(true);
    expect((await row(id)).cancel_requested_at).not.toBeNull();
    await db.updateTable('taskqueue_queuedtask').set({ status: 'done' }).execute();
    expect(await jobs.cancel(id)).toBe(false);
    expect(await jobs.cancel('0'.repeat(32))).toBe(false);
  });

  it('requestCancel stamps the running rows of a name whose first argument matches', async () => {
    const a = await jobs.enqueue('sample.double', ['job-1', 'x']);
    const b = await jobs.enqueue('sample.double', ['job-2', 'x']);
    const c = await jobs.enqueue('sample.double', ['job-1', 'y']);
    await jobs.internals.claim(['quick']);
    await jobs.internals.claim(['quick']); // a and b run; c stays queued
    expect(await jobs.requestCancel('sample.double', 'job-1')).toBe(1);
    expect((await row(a)).cancel_requested_at).not.toBeNull();
    expect((await row(b)).cancel_requested_at).toBeNull();
    expect((await row(c)).cancel_requested_at).toBeNull();
  });
});

describe('busy', () => {
  it('is true while work is queued or running, and not once it has ended', async () => {
    expect(await jobs.busy()).toBe(false);
    await jobs.enqueue('sample.double', [1]);
    expect(await jobs.busy()).toBe(true);
    await jobs.internals.claim(['quick']);
    expect(await jobs.busy()).toBe(true);
    await db.updateTable('taskqueue_queuedtask').set({ status: 'failed' }).execute();
    expect(await jobs.busy()).toBe(false);
  });

  it('does not count a maintenance task', async () => {
    jobs.defineTask<[], null>(
      { name: 'sample.housekeeping', queue: 'quick', maintenance: true },
      async () => null,
    );
    await jobs.enqueue('sample.housekeeping', []);
    expect(await jobs.busy()).toBe(false);
    await jobs.enqueue('sample.double', [1]);
    expect(await jobs.busy()).toBe(true);
  });

  it('does not count the queue’s own scheduled runs', async () => {
    const scheduled = createJobs({ db, schedules: { 'sample.nightly': 3600 } });
    await scheduled.enqueue('sample.double', [1]);
    await db.updateTable('taskqueue_queuedtask').set({ name: 'sample.nightly' }).execute();
    expect(await scheduled.busy()).toBe(false);
    // a module's task that names its own schedule joins them
    const own = createJobs({ db });
    own.defineTask<[], null>(
      { name: 'sample.sweeper', queue: 'quick', everySeconds: 600 },
      async () => null,
    );
    await db.updateTable('taskqueue_queuedtask').set({ name: 'sample.sweeper' }).execute();
    expect(await own.busy()).toBe(false);
    await db.updateTable('taskqueue_queuedtask').set({ name: 'sample.double' }).execute();
    expect(await own.busy()).toBe(true);
  });
});

describe('what the queue clears', () => {
  it('finished rows are dropped after a day, a waiting group keeps its rows', async () => {
    const old = new Date(Date.now() - 2 * 24 * 3600_000);
    const base = {
      queue: 'quick',
      args: '[]',
      kwargs: '{}',
      run_at: toDbDate(new Date()),
      soft_time_limit: 1,
      time_limit: 1,
      retries: 0,
      crashes: 0,
      kill_reason: '',
      created_at: toDbDate(old),
      started_at: null,
      cancel_requested_at: null,
      callback: null,
      result: null,
    };
    const ids = ['a', 'b', 'c', 'd'].map((c) => c.repeat(32));
    await db
      .insertInto('taskqueue_queuedtask')
      .values([
        {
          ...base,
          id: ids[0]!,
          name: 'x',
          status: 'done',
          finished_at: toDbDate(old),
          group: null,
        },
        {
          ...base,
          id: ids[1]!,
          name: 'y',
          status: 'done',
          finished_at: toDbDate(new Date()),
          group: null,
        },
        {
          ...base,
          id: ids[2]!,
          name: 'g',
          status: 'done',
          finished_at: toDbDate(old),
          group: 'g'.padEnd(32, '0'),
        },
        {
          ...base,
          id: ids[3]!,
          name: 'g',
          status: 'queued',
          finished_at: null,
          group: 'g'.padEnd(32, '0'),
        },
      ])
      .execute();
    expect(await jobs.internals.cleanup()).toBe(1);
    const left = await db.selectFrom('taskqueue_queuedtask').select('id').orderBy('id').execute();
    expect(left.map((r) => r.id)).toEqual([ids[1], ids[2], ids[3]]);
  });
});
