// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// One process of the node:sqlite concurrency gate. Run by gate/run.mjs:
//   worker.mjs init <db>                                  create the schema
//   worker.mjs run <db> <seconds> <IMMEDIATE|DEFERRED> <id>   loop, print one JSON summary line
// Each loop: (1) a transaction queues a job (the real QueuedTask table), (2) a transaction claims the oldest pending
// job with a conditional UPDATE, (3) 5 ms of work outside any transaction, (4) a transaction writes two output rows
// and completes the job, (5) a read of the newest jobs, the outputs of ten and a count. Every error is counted by kind:
// the gate fails on any "database is locked".
import { openDatabase, migrate, tx, toDbDate, type Db } from '../src/index.js';
import { sql } from 'kysely';

const [mode, path, secondsArg, txMode, workerId] = process.argv.slice(2);

async function setup(db: Db): Promise<void> {
  migrate(db);
  await sql`create table if not exists gate_output (
    id integer primary key autoincrement,
    task_id text not null references taskqueue_queuedtask (id),
    note text not null
  )`.execute(db);
}

interface Summary {
  worker: string;
  completed: number;
  locked: number;
  otherErrors: string[];
  unfinished: number;
  writeMs: number[];
  readMs: number[];
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => toDbDate(new Date());

async function loop(db: Db, seconds: number, id: string): Promise<Summary> {
  const summary: Summary = {
    worker: id,
    completed: 0,
    locked: 0,
    otherErrors: [],
    unfinished: 0,
    writeMs: [],
    readMs: [],
  };
  const fail = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    if (/database is locked|SQLITE_BUSY/i.test(message)) summary.locked++;
    else summary.otherErrors.push(message.slice(0, 200));
  };
  const timed = async <T>(into: number[], fn: () => Promise<T>): Promise<T> => {
    const start = performance.now();
    try {
      return await fn();
    } finally {
      into.push(performance.now() - start);
    }
  };
  const deadline = Date.now() + seconds * 1000;
  let n = 0;
  while (Date.now() < deadline) {
    let claimed: string | undefined;
    try {
      await timed(summary.writeMs, () =>
        tx(db, async (trx) => {
          await trx
            .insertInto('taskqueue_queuedtask')
            .values({
              id: `${id}${String(n++).padStart(31 - id.length, '0')}`,
              name: 'gate.job',
              queue: 'quick',
              args: '[]',
              kwargs: '{}',
              status: 'pending',
              run_at: now(),
              soft_time_limit: 0,
              time_limit: 0,
              retries: 0,
              crashes: 0,
              kill_reason: '',
              group: null,
              callback: null,
              result: null,
              created_at: now(),
              started_at: null,
              finished_at: null,
            })
            .execute();
        }),
      );
      claimed = await timed(summary.writeMs, () =>
        tx(db, async (trx) => {
          const next = await trx
            .selectFrom('taskqueue_queuedtask')
            .select('id')
            .where('status', '=', 'pending')
            .orderBy('run_at')
            .limit(1)
            .executeTakeFirst();
          if (!next) return undefined;
          const result = await trx
            .updateTable('taskqueue_queuedtask')
            .set({ status: 'running', started_at: now() })
            .where('id', '=', next.id)
            .where('status', '=', 'pending')
            .executeTakeFirstOrThrow();
          return result.numUpdatedRows === 1n ? next.id : undefined;
        }),
      );
    } catch (error) {
      fail(error);
      continue;
    }
    if (claimed === undefined) continue;
    await sleep(5);
    try {
      const taskId = claimed;
      await timed(summary.writeMs, () =>
        tx(db, async (trx) => {
          for (const note of ['a', 'b']) {
            await trx
              .insertInto('gate_output' as never)
              .values({ task_id: taskId, note } as never)
              .execute();
          }
          await trx
            .updateTable('taskqueue_queuedtask')
            .set({ status: 'done', finished_at: now() })
            .where('id', '=', taskId)
            .execute();
        }),
      );
      summary.completed++;
    } catch (error) {
      summary.unfinished++;
      fail(error);
    }
    try {
      await timed(summary.readMs, async () => {
        await db
          .selectFrom('taskqueue_queuedtask')
          .selectAll()
          .orderBy('created_at', 'desc')
          .limit(50)
          .execute();
        await sql`select * from gate_output order by id desc limit 10`.execute(db);
        await db
          .selectFrom('taskqueue_queuedtask')
          .select(sql<number>`count(*)`.as('n'))
          .execute();
      });
    } catch (error) {
      fail(error);
    }
  }
  return summary;
}

async function main(): Promise<void> {
  const db = await openDatabase({
    path: path!,
    busyTimeoutMs: 20_000,
    transactionMode: txMode === 'DEFERRED' ? 'DEFERRED' : 'IMMEDIATE',
  });
  if (mode === 'init') {
    await setup(db);
  } else {
    process.stdout.write(`${JSON.stringify(await loop(db, Number(secondsArg), workerId!))}\n`);
  }
  await db.destroy();
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(2);
});
