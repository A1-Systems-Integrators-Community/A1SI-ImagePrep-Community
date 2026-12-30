// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What the image and library tasks do with a module's part (`ImagePart`, `PipelineModule`), through the queue and the real
// worker handler: its kind of original is decoded by the module, its steps run, what its host half hands
// over is all its worker half gets, and its refusals are the image's.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ProcError } from '@imageprep/procs';
import { FAILURE_MESSAGES, STEPS_DIFFER } from '../src/index.js';
import { dashed, photo } from './helpers.js';
import { inProcessRunIn, world, type World } from './job-world.js';
import {
  looks,
  NOTE,
  SKETCH_MAX_BYTES,
  sketchCalls,
  sketchModule,
  sketchPart,
  type SketchCalls,
} from './sketch.js';

/** What the module says of the sketch it decoded for a job. */
const INFO = { width: 40, height: 30, done: true };
let w: World;
let calls: SketchCalls;
beforeEach(async () => {
  calls = sketchCalls();
  w = await world({ parts: [sketchPart(calls)], modules: [sketchModule] });
});
afterEach(async () => {
  await w.close();
});

/** A sketch as an import leaves it: its size and EXIF are not known. */
async function sketch(name = 'page.skt', hash = 'd'.repeat(64)) {
  const id = await w.addImage({ name, hash, data: Buffer.from('SKT1 lines and curves') });
  await w.db
    .updateTable('images_image')
    .set({ width: null, height: null, exif_data: '{}' })
    .where('id', '=', id)
    .execute();
  return id;
}

async function runJob(options: Record<string, unknown>, ids: string[]) {
  const job = await w.addJob({ output_format: 'png', quality: 90, ...options }, ids);
  await w.jobs.enqueue('processing.process_batch', [dashed(job), '1']);
  await w.jobs.runPending();
  const row = await w.db
    .selectFrom('processing_processingjob')
    .selectAll()
    .where('id', '=', job)
    .executeTakeFirstOrThrow();
  const history = await w.db
    .selectFrom('processing_processinghistory')
    .select(['operation', 'parameters', 'image_id'])
    .where('job_id', '=', job)
    .orderBy('created_at')
    .execute();
  const outputs = await w.db
    .selectFrom('images_outputimage')
    .selectAll()
    .where('job_id', '=', job)
    .execute();
  return { row, history, outputs, errors: JSON.parse(row.error_summary) as unknown[] };
}
const processCalls = () => w.calls.filter((c) => c.payload['op'] === 'process');

async function thumbnails(id: string) {
  const task = await w.jobs.enqueue('processing.generate_thumbnails', [dashed(id), '1']);
  await w.jobs.runPending();
  const stored = await w.db
    .selectFrom('taskqueue_queuedtask')
    .select('result')
    .where('id', '=', task)
    .executeTakeFirstOrThrow();
  return JSON.parse(stored.result!) as { status: string; error?: string };
}
const image = (id: string) =>
  w.db.selectFrom('images_image').selectAll().where('id', '=', id).executeTakeFirstOrThrow();

describe("a job over a module's kind of original", () => {
  it('has it decoded by the module with the options and the space, and stores its row first', async () => {
    const id = await sketch();
    const options = { color_profile: 'display_p3', target_width: 20, lines: { width: 2 } };
    const { row, errors, history, outputs } = await runJob(options, [id]);
    expect([row.status, errors]).toEqual(['completed', []]);
    expect(calls.decodes).toHaveLength(1);
    const { file, run } = calls.decodes[0]!;
    expect(file.endsWith('page.skt')).toBe(true);
    expect([run.space, run.options['lines']]).toEqual(['display_p3', { width: 2 }]);
    expect([run.maxFileBytes, run.quick]).toEqual([SKETCH_MAX_BYTES, undefined]);
    expect(run.tempRoot.startsWith(w.dir)).toBe(true);
    expect(run.signal.aborted).toBe(false);
    // the module's row, then the pipeline's
    expect(history.map((h) => h.operation)).toEqual([
      'sketch_decode',
      'resize',
      'format_conversion',
    ]);
    expect(JSON.parse(history[0]!.parameters)).toEqual({
      info: INFO,
      limits: { maxPixels: 50_000_000, maxDimension: 10_000 },
    });
    expect([outputs[0]!.width, outputs[0]!.height]).toEqual([20, 15]);
  });

  it("hands the worker the decoded pixels, whose they are and the original's hash, never the file", async () => {
    const id = await sketch();
    await runJob({}, [id]);
    const [sent] = processCalls();
    expect(sent!.payload['decoded']).toEqual({
      by: 'sketch',
      info: INFO,
      space: 'srgb',
    });
    expect(sent!.payload['seedKey']).toBe('d'.repeat(64));
    // a row without its hash: the file is read for it
    const unhashed = await sketch('page.skt', '');
    await runJob({}, [unhashed]);
    expect(processCalls()[1]!.payload['seedKey']).toMatch(/^[0-9a-f]{64}$/);
    expect(processCalls()[1]!.payload['seedKey']).not.toBe('d'.repeat(64));
  });

  it("shows the module's own refusal, and nothing else that was thrown", async () => {
    const refused = await sketch('refuse.skt');
    const boom = await sketch('boom.skt');
    const plain = await w.addImage();
    const { row, errors } = await runJob({}, [refused, boom, plain]);
    expect([row.status, row.completed_images, row.failed_images]).toEqual(['partial', 1, 2]);
    expect(errors).toEqual([
      { image_id: dashed(refused), error: 'The sketch is refused: too many lines.' },
      { image_id: dashed(boom), error: FAILURE_MESSAGES.error },
    ]);
  });
});

describe("the thumbnails of a module's kind of original", () => {
  it('come from a quick look, and from another when the worker cannot finish the first', async () => {
    const id = await sketch();
    expect((await thumbnails(id)).status).toBe('success');
    expect(looks(calls)).toEqual(['first', 'again']);
    expect(calls.decodes[0]!.run).toMatchObject({ options: {}, space: 'srgb' });
    const made = await w.db
      .selectFrom('images_outputimage')
      .select(['kind', 'width', 'height'])
      .where('source_id', '=', id)
      .execute();
    expect(made).toHaveLength(3);
    expect(made.every((t) => t.kind === 'thumbnail')).toBe(true);
  });

  it('fill in the size and the EXIF the import could not read, and keep what is stored', async () => {
    const id = await sketch();
    await thumbnails(id);
    const filled = await image(id);
    expect([filled.width, filled.height]).toEqual([4000, 3000]);
    expect(JSON.parse(filled.exif_data)).toEqual({ Make: 'Pencil' });

    const kept = await sketch('kept.skt');
    await w.db
      .updateTable('images_image')
      .set({ exif_data: JSON.stringify({ Make: 'Kept' }), width: 10, height: 10 })
      .where('id', '=', kept)
      .execute();
    expect((await thumbnails(kept)).status).toBe('success');
    const after = await image(kept);
    expect(JSON.parse(after.exif_data)).toEqual({ Make: 'Kept' });
    expect([after.width, after.height]).toEqual([10, 10]);

    // a file with no EXIF leaves the row's empty
    const plain = await sketch('plain.skt');
    expect((await thumbnails(plain)).status).toBe('success');
    expect(JSON.parse((await image(plain)).exif_data)).toEqual({});
  });

  it("fail with the module's refusal, or the fixed text when neither look can be finished", async () => {
    const refused = await sketch('refuse.skt');
    expect(await thumbnails(refused)).toEqual({
      status: 'failed',
      error: 'The sketch is refused: too many lines.',
    });
    expect(looks(calls)).toEqual(['first']);
    const never = await sketch('never.skt');
    const { status, error } = await thumbnails(never);
    expect([status, error]).toEqual(['failed', 'The picture could not be decoded.']);
    // asked twice, not for ever, and nothing was filled in
    expect(looks(calls)).toEqual(['first', 'first', 'again']);
    expect((await image(never)).width).toBeNull();
  });

  it('ask again only when the first look cannot be finished: any other failure is final', async () => {
    await w.close();
    w = await world({
      parts: [sketchPart(calls)],
      runIn: () => async () => {
        throw new ProcError('failed', 'the disk is full');
      },
    });
    const id = await sketch();
    expect(await thumbnails(id)).toEqual({ status: 'failed', error: FAILURE_MESSAGES.error });
    expect(looks(calls)).toEqual(['first']);
  });
});

describe("a module's steps in a job", () => {
  it('run in the worker with what the host half handed over', async () => {
    const id = await w.addImage({ data: await photo(64, 48, 'png') });
    const { row, history, outputs } = await runJob({ stamp: 'blue', stamp_note: true }, [id]);
    expect(row.status).toBe('completed');
    expect(history.map((h) => h.operation)).toEqual(['stamp', 'stamp_note', 'format_conversion']);
    expect(JSON.parse(history[0]!.parameters)).toEqual({ name: 'photo.jpg' });
    const bytes = await w.files.read(outputs[0]!.file, 10 ** 7);
    expect(bytes.subarray(-NOTE.length).toString('latin1')).toBe(NOTE);
    expect(bytes.length).toBe(outputs[0]!.file_size);
  });

  it("are the job's stages: a cancel while one runs names it", async () => {
    const ref: { db?: World['db'] } = {};
    await w.close();
    w = await world({
      parts: [sketchPart(calls)],
      runIn: (sent) => {
        const inner = inProcessRunIn(sent, [sketchModule]);
        return (async (kind: never, payload: never, limits: { onProgress?(f: number): void }) => {
          // the job is cancelled between the worker's start and its first step's report
          let flipped: Promise<unknown> | null = null;
          const onProgress = (fraction: number) => {
            flipped ??= ref
              .db!.updateTable('processing_processingjob')
              .set({ status: 'cancelled' })
              .execute();
            void flipped.then(() => limits.onProgress?.(fraction));
          };
          return inner(kind, payload, { ...limits, onProgress } as never);
        }) as never;
      },
    });
    ref.db = w.db;
    const { history, outputs } = await runJob({ stamp: 'blue' }, [await w.addImage()]);
    expect(history.map((h) => [h.operation, JSON.parse(h.parameters)])).toEqual([
      ['cancelled', { during: 'stamp' }],
    ]);
    expect(outputs).toEqual([]);
  });

  it('get nothing else from the host: the payload holds only what was handed over', async () => {
    const id = await w.addImage();
    await runJob({ stamp: 'blue' }, [id]);
    await runJob({}, [id]);
    const [stamped, plain] = processCalls().map((c) => c.payload);
    expect(stamped!['handed']).toEqual({ sketch: { name: 'photo.jpg' } });
    expect(plain!['handed']).toEqual({ sketch: null });
    for (const payload of [stamped!, plain!]) {
      expect(Object.keys(payload).sort()).toEqual(
        [
          'handed',
          'input',
          'maxFileBytes',
          'memoryBytes',
          'op',
          'options',
          'organizationId',
          'output',
          'phase',
          'pipelineWorkers',
          'steps',
        ].sort(),
      );
    }
  });

  it('fail the image when the worker has no half of the module: they are not skipped without a word', async () => {
    await w.close();
    w = await world({ parts: [sketchPart(calls)], modules: [] });
    const id = await w.addImage();
    const { row, errors, outputs } = await runJob({ stamp: 'blue' }, [id]);
    expect(row.status).toBe('failed');
    expect(errors).toEqual([{ image_id: dashed(id), error: STEPS_DIFFER }]);
    expect(outputs).toEqual([]);
    // a job that asks nothing of the module has the same steps on both sides
    expect((await runJob({}, [id])).row.status).toBe('completed');
  });

  it('fail the image with the text of a refusal the host half throws, before any worker starts', async () => {
    const id = await w.addImage();
    const refused = await runJob({ stamp: 'refused' }, [id]);
    expect(refused.row.status).toBe('failed');
    expect(refused.errors).toEqual([{ image_id: dashed(id), error: 'This stamp is refused.' }]);
    // any other error is not the person's to read
    const broken = await runJob({ stamp: 'broken' }, [id]);
    expect(broken.errors).toEqual([{ image_id: dashed(id), error: FAILURE_MESSAGES.error }]);
    expect([refused.outputs, broken.outputs, w.calls]).toEqual([[], [], []]);
    // the picture itself is fine
    expect((await runJob({ stamp: 'blue' }, [id])).row.status).toBe('completed');
  });
});
