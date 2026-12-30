// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The job half of an upscale: progress rows, a cancel between the two halves, discarding. The upscale child is the
// real worker bundle (no model: Lanczos with its reason), the `pipeline` worker is the handler run in this process.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunIn } from '@imageprep/contract';
import { runUpscale, upscaleMemoryBytes } from '@imageprep/upscale';
import { dashed } from './helpers.js';
import { inProcessRunIn, world, type World } from './job-world.js';
import { createUpscaleSupport } from '../src/index.js';
import { limit } from '../../../test/machine.mjs';

// The real `runUpscale`, watched: a test reads the memory cap a job asks the child for.
vi.mock('@imageprep/upscale', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@imageprep/upscale')>();
  return { ...actual, runUpscale: vi.fn(actual.runUpscale) };
});

const engineRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const nodeModules = path.join(engineRoot, 'node_modules');
let bundle: string;
beforeAll(async () => {
  bundle = path.join(nodeModules, '.cache', `imageprep-tasks-upscale-${process.pid}`);
  await build({
    entryPoints: {
      'upscale-upscale': path.join(engineRoot, 'packages/upscale/src/worker/upscale.ts'),
    },
    outdir: bundle,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['sharp', 'onnxruntime-node', 'better-sqlite3'],
    banner: {
      js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
    logLevel: 'silent',
  });
});
afterAll(() => rmSync(bundle, { recursive: true, force: true }));

let w: World;
let scratch: string;
const PNG2 = { output_format: 'png', quality: 90, target_width: 48, upscale_scale: 2 };

async function make(runIn?: (calls: never[]) => RunIn, platform?: string) {
  scratch = mkdtempSync(path.join(os.tmpdir(), 'imageprep-upscale-jobs-'));
  const upscale = createUpscaleSupport({
    dataDir: scratch,
    tempRoot: scratch,
    entry: path.join(bundle, 'upscale-upscale.mjs'),
    nodeModules,
    modelFile: null,
    pipelineSlots: 1,
    ...(platform ? { platform } : {}),
  });
  w = await world({ upscale, ...(runIn ? { runIn: runIn as never } : {}) });
}
beforeEach(() => make());
afterEach(async () => {
  await w.close();
  rmSync(scratch, { recursive: true, force: true });
});

const job = (id: string) =>
  w.db
    .selectFrom('processing_processingjob')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
const history = (id: string) =>
  w.db
    .selectFrom('processing_processinghistory')
    .select(['operation', 'status', 'parameters', 'output_id'])
    .where('job_id', '=', id)
    .orderBy('created_at')
    .execute();
const start = async (id: string) => {
  await w.jobs.enqueue('processing.process_batch', [dashed(id), '1']);
  await w.jobs.runPending();
};

describe('progress of an upscaling image', () => {
  it('only grows, names each step, and leaves the job clean afterwards', async () => {
    await sql`CREATE TABLE plog (stage TEXT, value REAL)`.execute(w.db);
    await sql`CREATE TRIGGER plog_t AFTER UPDATE OF image_progress ON processing_processingjob
      BEGIN INSERT INTO plog VALUES (new.stage, new.image_progress); END`.execute(w.db);
    const a = await w.addImage();
    const id = await w.addJob(PNG2, [a]);
    await start(id);
    const done = await job(id);
    expect([done.status, done.stage, done.image_progress, done.image_eta_seconds]).toEqual([
      'completed',
      '',
      0,
      null,
    ]);
    const log = (
      await sql<{ stage: string; value: number }>`SELECT stage, value FROM plog`.execute(w.db)
    ).rows;
    const during = log.filter((r) => r.stage !== '');
    expect(during.map((r) => r.stage)).toEqual(
      expect.arrayContaining(['Resizing', 'Upscaling', 'Format conversion']),
    );
    const values = during.map((r) => r.value);
    expect(values).toEqual([...values].sort((x, y) => x - y));
    expect(values[values.length - 1]).toBeGreaterThan(0.9); // the upscale is 90% of this image
    const ops = await history(id);
    expect(ops.map((h) => h.operation)).toEqual(['resize', 'upscale', 'format_conversion']);
    expect(JSON.parse(ops[1]!.parameters)).toMatchObject({
      scale: 2,
      backend: 'lanczos',
      reason_code: 'model_missing',
    });
  });
});

describe("the upscale child's memory cap", () => {
  it('counts the CPU session when the machine has no accelerator (every upscale on Linux was killed for memory)', async () => {
    await w.close();
    rmSync(scratch, { recursive: true, force: true });
    await make(undefined, 'linux'); // no CoreML or DirectML: the configured accelerator is null
    const watched = vi.mocked(runUpscale);
    watched.mockClear();
    const a = await w.addImage();
    const id = await w.addJob(PNG2, [a]);
    await start(id);
    expect((await job(id)).status).toBe('completed');
    expect(watched).toHaveBeenCalledTimes(1);
    const [raster, scale, config] = watched.mock.calls[0]!;
    const channels = raster.channels as 3 | 4; // the step's input is RGB or RGBA
    expect(config.accelerator).toBeNull();
    const withSession = upscaleMemoryBytes(raster.width, raster.height, scale, channels, 'cpu');
    expect(config.memoryBytes).toBe(withSession);
    // the cap of a Lanczos-only run (no session) is what a null provider gives: it is smaller by the session
    expect(withSession).toBeGreaterThan(
      upscaleMemoryBytes(raster.width, raster.height, scale, channels, null),
    );
  });
});

describe('a cancel between the two halves', () => {
  it('stops before the upscale, keeps nothing, and leaves one cancelled row naming the step', async () => {
    await w.close();
    rmSync(scratch, { recursive: true, force: true });
    let jobId = '';
    const ref: { db?: World['db'] } = {};
    await make((calls) => {
      const inner = inProcessRunIn(calls as never);
      return (async (kind: never, payload: never, limits: never) => {
        const out = await inner(kind, payload, limits);
        // the job is cancelled while the first half's answer is on its way back
        if ((payload as { phase?: string }).phase === 'head') {
          await ref
            .db!.updateTable('processing_processingjob')
            .set({ status: 'cancelled' })
            .where('id', '=', jobId)
            .execute();
        }
        return out;
      }) as unknown as RunIn;
    });
    ref.db = w.db;
    const a = await w.addImage();
    jobId = await w.addJob(PNG2, [a], 1, 'pending');
    await w.jobs.enqueue('processing.process_batch', [dashed(jobId), '1']);
    await w.jobs.runPending();
    const rows = await history(jobId);
    expect(rows.map((r) => [r.operation, r.status])).toEqual([['cancelled', 'skipped']]);
    expect(JSON.parse((await history(jobId))[0]!.parameters)).toEqual({ during: 'upscale' });
    const outputs = await w.db
      .selectFrom('images_outputimage')
      .select('id')
      .where('job_id', '=', jobId)
      .execute();
    expect(outputs).toEqual([]);
    expect((await job(jobId)).status).toBe('cancelled');
  });
});

describe('an upscale stopped by the queue, not by a cancel', () => {
  /** The image's task reaches its upscale, `during` happens, and the real `runUpscale` then sees the aborted signal. */
  const upscaleDuring = async (during: () => void) => {
    const actual = await vi.importActual<typeof import('@imageprep/upscale')>('@imageprep/upscale');
    const watched = vi.mocked(runUpscale);
    watched.mockClear();
    let reached = () => {};
    const ran = new Promise<void>((resolve) => (reached = resolve));
    watched.mockImplementationOnce(async (raster, scale, config, call) => {
      const signal = call!.signal!;
      const aborted = new Promise((resolve) => signal.addEventListener('abort', resolve));
      during();
      if (!signal.aborted) await aborted;
      reached();
      return actual.runUpscale(raster, scale, config, call);
    });
    const id = await w.addJob(PNG2, [await w.addImage()]);
    await w.jobs.enqueue('processing.process_batch', [dashed(id), '1']);
    return { id, ran };
  };
  const member = () =>
    w.db
      .selectFrom('taskqueue_queuedtask')
      .select(['status', 'crashes', 'result'])
      .where('name', '=', 'processing.process_single_image')
      .executeTakeFirstOrThrow();

  it('goes back on the queue when the app quits, and finishes after the next start', async () => {
    let stopped: Promise<void> | undefined;
    const { id, ran } = await upscaleDuring(() => void (stopped = w.jobs.stop()));
    await w.jobs.start();
    await ran;
    await stopped;
    expect(await member()).toEqual({ status: 'queued', crashes: 0, result: null });
    expect(await history(id)).toEqual([]); // no "Cancelled by the user."
    await w.jobs.runPending();
    expect((await job(id)).status).toBe('completed');
    expect((await history(id)).map((h) => h.operation)).toEqual([
      'resize',
      'upscale',
      'format_conversion',
    ]);
  });

  it('is a timeout when the soft limit ends it', async () => {
    await sql`CREATE TRIGGER soft_t AFTER INSERT ON taskqueue_queuedtask
      WHEN new.name = 'processing.process_single_image'
      BEGIN UPDATE taskqueue_queuedtask SET soft_time_limit = 3 WHERE id = new.id; END`.execute(
      w.db,
    );
    const { id, ran } = await upscaleDuring(() => {});
    await w.jobs.start();
    await ran;
    await vi.waitFor(async () => expect((await job(id)).status).toBe('failed'), limit(10_000));
    expect(JSON.parse((await member()).result!)).toMatchObject({ status: 'failed' });
    expect((await history(id)).map((h) => h.operation)).not.toContain('cancelled');
  });
});

describe('discarding a cancelled image', () => {
  it("does nothing for an image that does not exist or is another organization's, and leaves other jobs' images alone", async () => {
    const a = await w.addImage();
    const b = await w.addImage({ org: 2 });
    const one = await w.addJob({ output_format: 'png', quality: 90 }, [a]);
    const two = await w.addJob({ output_format: 'png', quality: 90 }, [a]);
    await start(one);
    await start(two);
    await w.run.discardCancelled(dashed(one), 1, dashed('0'.repeat(32)), '');
    await w.run.discardCancelled(dashed(one), 1, dashed(b), '');
    await w.run.discardCancelled(dashed(one), 1, 'not an id', '');
    expect((await history(one)).map((h) => h.operation)).toEqual(['format_conversion']);
    await w.run.discardCancelled(dashed(one), 1, dashed(a), 'x');
    expect((await history(one)).map((h) => h.operation)).toEqual(['cancelled']);
    // the other job's output and history stay
    expect((await history(two)).map((h) => h.operation)).toEqual(['format_conversion']);
    const kept = await w.db
      .selectFrom('images_outputimage')
      .select('id')
      .where('job_id', '=', two)
      .execute();
    expect(kept).toHaveLength(1);
  });
});

describe('the limits of an upscale job', () => {
  it('the members get the minutes the model needs; a plain job keeps the defaults', async () => {
    const support = createUpscaleSupport({
      dataDir: scratch,
      tempRoot: scratch,
      entry: null,
      nodeModules,
      modelFile: null,
      pipelineSlots: 1,
    });
    const [soft, hard] = support.limits();
    expect([soft > 90, hard - soft]).toEqual([true, 30]);
    expect(support.available).toBe(false);
  });
});
