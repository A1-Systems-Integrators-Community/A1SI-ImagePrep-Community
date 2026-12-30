// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The image job's task bodies, their seeding and the job half of a batch: the queue runs `process_batch`, then one
// `process_single_image` per image, then `batch_complete`; the pipeline runs in the real worker handler (in this
// process), the rows are the app's.
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProcError } from '@imageprep/procs';
import { dashed, photo } from './helpers.js';
import { inProcessRunIn, noUpscale, world, type World } from './job-world.js';
import { FAILURE_MESSAGES } from '../src/index.js';
import { limit } from '../../../test/machine.mjs';

let w: World;
beforeEach(async () => {
  w = await world();
});
afterEach(async () => {
  await w.close();
});

const job = (id: string) =>
  w.db
    .selectFrom('processing_processingjob')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
const outputs = (jobId: string) =>
  w.db
    .selectFrom('images_outputimage')
    .selectAll()
    .where('job_id', '=', jobId)
    .orderBy('created_at')
    .execute();
const history = (jobId: string) =>
  w.db
    .selectFrom('processing_processinghistory')
    .selectAll()
    .where('job_id', '=', jobId)
    .orderBy('created_at')
    .execute();

/** Queues the job as the create route does and runs the queue dry. */
async function runJob(jobId: string, org = '1') {
  await w.jobs.enqueue('processing.process_batch', [dashed(jobId), org]);
  await w.jobs.runPending();
}

/** One image task through the queue, as the group runs it; its recorded result. */
async function single(jobId: string, imageId: string) {
  const task = await w.jobs.enqueue('processing.process_single_image', [
    dashed(jobId),
    dashed(imageId),
    '1',
  ]);
  await w.jobs.runPending();
  const row = await w.db
    .selectFrom('taskqueue_queuedtask')
    .select('result')
    .where('id', '=', task)
    .executeTakeFirstOrThrow();
  return JSON.parse(row.result ?? 'null');
}
const PNG = { output_format: 'png', quality: 90 };

describe('a job runs end to end', () => {
  it('queues one task per image, runs the pipeline, stores the output and finalises the job', async () => {
    const a = await w.addImage();
    const b = await w.addImage({ data: await photo(80, 80, 'png'), name: 'square.png' });
    const id = await w.addJob(
      { ...PNG, target_width: 48, resize_mode: 'fit', preset_name: 'Small' },
      [a, b],
    );
    await runJob(id);
    const done = await job(id);
    expect([done.status, done.total_images, done.completed_images, done.failed_images]).toEqual([
      'completed',
      2,
      2,
      0,
    ]);
    expect([done.stage, done.image_progress, done.completed_at === null]).toEqual(['', 0, false]);
    const rows = await outputs(id);
    expect(rows).toHaveLength(2);
    const first = rows.find((r) => r.source_id === a)!;
    expect([first.kind, first.format, first.width, first.height, first.preset_label]).toEqual([
      'variant',
      'png',
      48,
      32,
      'Small',
    ]);
    expect(first.file).toMatch(new RegExp(`^1/outputs/${dashed(a)}/[0-9a-f-]{36}\\.png$`));
    expect((await w.files.read(first.file, 10 ** 8)).length).toBe(first.file_size);
    // the output's score is stored from the worker's answer, with the engine's name
    expect(first.ai_detection_score).toBeGreaterThanOrEqual(0);
    expect(first.ai_detection_engine).toBe('heuristic-v2.1');
    expect(JSON.parse(first.ai_score_details).length).toBeGreaterThan(5);
    // history: the decode's rows (none for a plain JPEG), then each step, all linked to the output
    const ops = (await history(id)).filter((h) => h.image_id === a);
    expect(ops.map((h) => h.operation)).toEqual(['resize', 'format_conversion']);
    expect(ops.every((h) => h.output_id === first.id && h.status === 'success')).toBe(true);
    expect(JSON.parse(ops[1]!.parameters)).toMatchObject({ format: 'png', quality: 90 });
  });

  it.each([
    ['stores its score', false],
    ['keeps the image when that fails', true],
  ])('scores a large output in a second worker and %s', async (_, fails) => {
    await w.close();
    w = await world({
      runIn: (calls) => {
        const inner = inProcessRunIn(calls);
        return (async (kind: never, payload: { op: string }, limits: never) => {
          if (payload.op === 'score' && fails) throw new ProcError('failed', 'no score');
          const answer = (await inner(kind, payload as never, limits)) as object;
          // what the worker answers above `SCORE_APART_PIXELS`
          return payload.op === 'process' ? { ...answer, score: null, scoreApart: true } : answer;
        }) as never;
      },
    });
    const a = await w.addImage();
    const id = await w.addJob(PNG, [a]);
    await runJob(id);
    expect((await job(id)).status).toBe('completed');
    expect(w.calls.map((c) => c.payload['op'])).toEqual(fails ? ['process'] : ['process', 'score']);
    const [row] = await outputs(id);
    expect([row!.ai_detection_score === null, row!.ai_detection_engine === '']).toEqual([
      fails,
      fails,
    ]);
  });

  it('keeps each task in its job: the group is queued with the hyphenated id first (the cancel stamps it)', async () => {
    const a = await w.addImage();
    const id = await w.addJob(PNG, [a]);
    await w.jobs.enqueue('processing.process_batch', [dashed(id), '1']);
    await w.jobs.runPending(['pipeline'], 1);
    const queued = await w.db
      .selectFrom('taskqueue_queuedtask')
      .select(['args', 'status'])
      .where('name', '=', 'processing.process_single_image')
      .execute();
    expect(queued.map((q) => [q.status, JSON.parse(q.args)])).toEqual([
      ['queued', [dashed(id), dashed(a), '1']],
    ]);
    await w.jobs.runPending();
    expect((await job(id)).status).toBe('completed');
  });

  it('a job with no images fails; a missing image fails that image only; the others finish as partial', async () => {
    const empty = await w.addJob(PNG, []);
    await runJob(empty);
    const e = await job(empty);
    expect(e.status).toBe('failed');
    expect(JSON.parse(e.error_summary)).toEqual([{ error: 'No images to process' }]);

    const good = await w.addImage();
    const gone = await w.addImage({ deleted: new Date() });
    const bad = await w.addImage({ data: Buffer.from('not an image at all'), name: 'junk.jpg' });
    const id = await w.addJob(PNG, [good, gone, bad]);
    await runJob(id);
    const done = await job(id);
    expect([done.status, done.completed_images, done.failed_images]).toEqual(['partial', 1, 2]);
    const errors = JSON.parse(done.error_summary) as { image_id: string; error: string }[];
    expect(errors.map((x) => x.image_id).sort()).toEqual([dashed(gone), dashed(bad)].sort());
    expect(errors.find((x) => x.image_id === dashed(bad))!.error).toMatch(/not a valid image/);
    expect(errors.find((x) => x.image_id === dashed(gone))!.error).toBe('Image not found');
  });

  it('every job id and image is within the task organization: another organization is "not found"', async () => {
    const other = await w.addImage({ org: 2 });
    const id = await w.addJob(PNG, [other], 1);
    await runJob(id);
    const done = await job(id);
    expect([done.status, done.failed_images]).toEqual(['failed', 1]);
    expect(await outputs(id)).toEqual([]);
    // a task that names a job of another organization finds nothing and touches nothing
    const mine = await w.addImage();
    const theirs = await w.addJob(PNG, [mine], 1);
    const result = await w.run.processSingle([dashed(theirs), dashed(mine), '2'], {
      log: () => {},
    } as never);
    expect(result).toEqual({ status: 'failed', image_id: dashed(mine), error: 'Job not found' });
    expect((await job(theirs)).failed_images).toBe(0);
  });

  it('runs again without a second output, and drops the history of an unfinished run', async () => {
    const a = await w.addImage();
    const id = await w.addJob(PNG, [a]);
    await w.db
      .insertInto('processing_processinghistory')
      .values({
        id: 'ab'.repeat(16),
        operation: 'resize',
        parameters: '{}',
        status: 'success',
        error_message: '',
        duration_ms: 1,
        created_at: '2026-05-01 00:00:00.000000',
        image_id: a,
        output_id: null,
        job_id: id,
      })
      .execute();
    await runJob(id);
    expect((await history(id)).some((h) => h.id === 'ab'.repeat(16))).toBe(false);
    const again = await w.run.processSingle([dashed(id), dashed(a), '1'], {
      log: () => {},
    } as never);
    expect(again.status).toBe('success');
    expect(await outputs(id)).toHaveLength(1);
  });
});

describe('a cancelled job keeps nothing', () => {
  it('skips an image of a cancelled job, and never queues a cancelled job', async () => {
    const a = await w.addImage();
    const id = await w.addJob(PNG, [a], 1, 'cancelled');
    await runJob(id);
    const done = await job(id);
    expect([done.status, done.total_images]).toEqual(['cancelled', 0]);
    expect(await outputs(id)).toEqual([]);
    const r = await single(id, a);
    expect(r).toEqual({ status: 'skipped', image_id: dashed(a), error: 'Job cancelled' });
  });

  it('discards the half-run: output, file and history go, one "cancelled" row stays', async () => {
    const a = await w.addImage();
    const id = await w.addJob(PNG, [a]);
    await runJob(id);
    const [out] = await outputs(id);
    await w.run.discardCancelled(dashed(id), 1, dashed(a), 'resize');
    expect(await outputs(id)).toEqual([]);
    expect(await w.files.exists(out!.file)).toBe(false);
    const rows = await history(id);
    expect(rows.map((r) => [r.operation, r.status, r.error_message])).toEqual([
      ['cancelled', 'skipped', 'Cancelled by the user.'],
    ]);
    expect(JSON.parse(rows[0]!.parameters)).toEqual({ during: 'resize' });
  });

  it('a cancel that arrives while the worker runs (found at its first step) stops the image and keeps nothing', async () => {
    await w.close();
    const ref: { db?: World['db'] } = {};
    const { inProcessRunIn } = await import('./job-world.js');
    w = await world({
      runIn: (calls) => {
        const inner = inProcessRunIn(calls);
        return (async (
          kind: never,
          payload: never,
          limits: { onProgress?: (f: number) => void },
        ) => {
          // the job is cancelled between the worker's start and its first step's report: the host learns it there
          const report = limits.onProgress;
          let flipped: Promise<unknown> | null = null;
          return inner(kind, payload, {
            ...limits,
            onProgress: (fraction: number) => {
              flipped ??= ref
                .db!.updateTable('processing_processingjob')
                .set({ status: 'cancelled' })
                .execute();
              void flipped.then(() => report?.(fraction));
            },
          } as never);
        }) as never;
      },
    });
    ref.db = w.db;
    const a = await w.addImage();
    const id = await w.addJob({ ...PNG, target_width: 40 }, [a], 1, 'running');
    const r = await single(id, a);
    expect(r).toEqual({ status: 'skipped', image_id: dashed(a), error: 'Job cancelled' });
    expect(await outputs(id)).toEqual([]);
    const rows = await history(id);
    expect(rows.map((x) => [x.operation, x.status])).toEqual([['cancelled', 'skipped']]);
    expect(JSON.parse(rows[0]!.parameters)).toEqual({ during: 'resize' });
    expect((await job(id)).completed_images).toBe(0);
  });

  it('a cancel after the last check, before the store: no output, no counter, no file', async () => {
    const a = await w.addImage();
    const id = await w.addJob(PNG, [a], 1, 'running');
    const put = w.files.put.bind(w.files);
    (w.files as { put: typeof w.files.put }).put = async (key, data, options) => {
      const stored = await put(key, data, options);
      if (key.includes('/outputs/')) {
        await w.db
          .updateTable('processing_processingjob')
          .set({ status: 'cancelled' })
          .where('id', '=', id)
          .execute();
      }
      return stored;
    };
    const r = await single(id, a);
    expect(r.status).toBe('skipped');
    expect(await outputs(id)).toEqual([]);
    const done = await job(id);
    expect([done.completed_images, done.failed_images]).toEqual([0, 0]);
    const left = await w.db.selectFrom('images_outputimage').select('file').execute();
    for (const row of left) expect(row.file).not.toMatch(/\/outputs\/[^/]+\/[0-9a-f-]{36}\.png$/);
    expect((await history(id)).map((x) => x.operation)).toEqual(['cancelled']);
  });
});

describe('what reaches error_summary', () => {
  const failing = (error: Error) => async () => {
    await w.close();
    w = await world({
      runIn: () =>
        (async () => {
          throw error;
        }) as never,
    });
    const a = await w.addImage();
    const id = await w.addJob(PNG, [a]);
    await runJob(id);
    return JSON.parse((await job(id)).error_summary)[0].error as string;
  };

  it("a library's own message (an ENOENT with the data folder and the user name) is replaced by the fixed text", async () => {
    const text = await failing(
      new ProcError(
        'failed',
        "ENOENT: no such file or directory, open '/Users/bob/data/tmp/imageprep-worker-1/input.bin'",
      ),
    )();
    expect(text).toBe(FAILURE_MESSAGES.error);
  });

  it("a refusal the worker sent with a code keeps its text, with the app's folders replaced", async () => {
    await w.close();
    let root = '';
    w = await world({
      runIn: () =>
        (async () => {
          throw new ProcError(
            'failed',
            `Refused near ${root}/tmp/x and /Users/bob/data`,
            'step_refused',
          );
        }) as never,
    });
    root = w.dir;
    const a = await w.addImage();
    const id = await w.addJob(PNG, [a]);
    await runJob(id);
    const text = JSON.parse((await job(id)).error_summary)[0].error as string;
    expect(text).toContain('Refused near <data>');
    expect(text).not.toContain(w.dir);
  });

  it("a step's own refusal reaches the user through the real worker handler, with a code", async () => {
    const a = await w.addImage();
    const id = await w.addJob({ ...PNG, background_removal: true }, [a]);
    await runJob(id);
    const text = JSON.parse((await job(id)).error_summary)[0].error as string;
    expect(text).toMatch(/^The processing step 'background_removal' is not available\.$/);
  });
});

describe('what the queue records when a run ends without a result', () => {
  it.each([
    ['memory', 'Processing needed more memory than is allowed.'],
    ['deadline', 'Processing took longer than its time limit.'],
  ] as const)(
    "a worker killed for %s is the task's outcome: the queue records the fixed text, once",
    async (kind, text) => {
      const { world: make } = await import('./job-world.js');
      await w.close();
      w = await make({
        runIn: () => async () => {
          throw new ProcError(kind, 'the worker said something else entirely');
        },
      });
      const a = await w.addImage();
      const id = await w.addJob(PNG, [a]);
      await runJob(id);
      const done = await job(id);
      expect(done.failed_images).toBe(1);
      expect(JSON.parse(done.error_summary)).toEqual([{ image_id: dashed(a), error: text }]);
      expect(done.status).toBe('failed');
    },
  );
});

describe('the upscale step between the two halves', () => {
  it('a model child that cannot run fails the image with a fixed text: the queue never sees it, and nothing is stored', async () => {
    await w.close();
    w = await world({
      upscale: {
        ...noUpscale(),
        available: true,
        config: () => ({
          entry: '/nonexistent/upscale-worker.mjs',
          tempRoot: path.join(w.dir, 'tmp'),
          modelFile: null,
          accelerator: null,
          threads: 1,
          deadlineMs: limit(20_000),
          memoryBytes: 2 ** 30,
        }),
      },
    });
    const a = await w.addImage();
    const id = await w.addJob({ ...PNG, upscale_scale: 2 }, [a]);
    await runJob(id);
    const done = await job(id);
    expect([done.status, done.failed_images]).toEqual(['failed', 1]);
    const error = (JSON.parse(done.error_summary) as { error: string }[])[0]!.error;
    expect(Object.values(FAILURE_MESSAGES)).toContain(error);
    expect(await outputs(id)).toEqual([]);
    // the first half ran in a worker, the second never started
    expect(w.calls.map((c) => c.payload['phase'])).toEqual(['head']);
  });
});

describe('the history of a width-only preset', () => {
  it('explains a narrower file in the job history', async () => {
    const image = await w.addImage({ data: await photo(900, 600, 'png'), name: 'photo.png' });
    const id = await w.addJob(
      { output_format: 'webp', quality: 85, target_width: 1920, resize_mode: 'fit_down' },
      [image],
    );
    await runJob(id);
    expect((await outputs(id)).map((o) => [o.width, o.height])).toEqual([[900, 600]]);
    const resize = (await history(id)).find((row) => row.operation === 'resize')!;
    expect(JSON.parse(resize.parameters)).toEqual({ enlarged: false, kept: [900, 600] });
  });
});
