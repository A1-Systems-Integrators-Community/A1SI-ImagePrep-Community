// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Threaded non-local means: the bytes equal the single-thread result for any number of threads, the planes are
// shared, the thread count follows the machine and the memory, and a cancel ends the threads (A-C05).
import { getEventListeners } from 'node:events';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { makeRaster } from '@imageprep/pixels';
import {
  CV_STEPS,
  MAX_NLM_THREADS,
  fastNlMeans,
  fastNlMeansColored,
  fastNlMeansThreaded,
  liveNlmThreads,
  nlmDenoise,
  nlmStripe,
  nlmThreads,
  prepareNlm,
  registerCvSteps,
  setNlmPipelineWorkers,
  setNlmThreads,
  stripeRows,
} from '../src/index.js';
import { context, fixtureBytes } from './helpers.js';

// a noisy plane with edges, 96 wide and 100 high (not a multiple of any stripe count)
function plane(width: number, height: number, cn: number, seed = 7): Uint8Array {
  const out = new Uint8Array(width * height * cn);
  let s = seed;
  for (let i = 0; i < out.length; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    const y = Math.floor(i / cn / width);
    out[i] = ((y >> 4) & 1 ? 60 : 160) + ((s >>> 16) % 41) - 20;
  }
  return out;
}

afterEach(() => setNlmThreads(null));

describe('threaded non-local means', () => {
  it('equals the single-thread bytes for 2, 3 and 4 threads, on one and two channels', async () => {
    for (const cn of [1, 2] as const) {
      const [w, h] = [90, 103];
      const src = plane(w, h, cn);
      const one = fastNlMeans(src, w, h, cn, 11);
      for (const threads of [1, 2, 3, 4]) {
        const many = await fastNlMeansThreaded(src, w, h, cn, 11, { threads });
        expect(
          Buffer.from(many).equals(Buffer.from(one)),
          `${cn} channel(s), ${threads} threads`,
        ).toBe(true);
      }
    }
    expect(liveNlmThreads()).toBe(0);
  });

  it('colour: the threaded pass equals the one-thread pass (a real fixture, 320 x 213)', async () => {
    const { decode } = await import('@imageprep/pixels');
    const { raster } = await decode(fixtureBytes('cv/noisy.png'), 'srgb');
    const data = raster.data as Uint8Array;
    const a = await fastNlMeansColored(data, raster.width, raster.height, 9, 9, { threads: 1 });
    const b = await fastNlMeansColored(data, raster.width, raster.height, 9, 9, { threads: 2 });
    expect(Buffer.from(b).equals(Buffer.from(a))).toBe(true);
  });

  it('the stripes share the planes: a stripe writes only its rows of the one output', () => {
    const [w, h] = [40, 64];
    const src = plane(w, h, 1);
    const whole = fastNlMeans(src, w, h, 1, 10);
    // the shared buffers as `fastNlMeansThreaded` builds them, two or three stripes run by hand on the SAME output
    const { planes, out, ew, table, shift } = prepareNlm(src, w, h, 1, 10);
    for (const [y0, y1] of stripeRows(h, 3))
      nlmStripe({ planes, out, width: w, cn: 1, ew, y0, y1, table, shift });
    expect(Buffer.from(new Uint8Array(out)).equals(Buffer.from(whole))).toBe(true);
  });

  it('stripes cover the rows exactly, with no empty stripe', () => {
    for (const [h, n] of [
      [100, 3],
      [7, 4],
      [1, 4],
      [64, 1],
    ] as const) {
      const rows = stripeRows(h, n);
      expect(rows[0]![0]).toBe(0);
      expect(rows.at(-1)![1]).toBe(h);
      for (let i = 1; i < rows.length; i++) expect(rows[i]![0]).toBe(rows[i - 1]![1]);
      expect(rows.every(([a, b]) => b > a)).toBe(true);
    }
  });
});

describe('the thread count', () => {
  it('is the cores less a quarter over the pipeline workers, at most 4, one on a short or a huge image', () => {
    const base = { width: 4000, height: 3000, budgetBytes: 64 * 2 ** 30 };
    expect(nlmThreads({ ...base, cpus: 12, pipelineWorkers: 2 })).toBe(4);
    expect(nlmThreads({ ...base, cpus: 8, pipelineWorkers: 2 })).toBe(3);
    expect(nlmThreads({ ...base, cpus: 4, pipelineWorkers: 2 })).toBe(1);
    expect(nlmThreads({ ...base, cpus: 64, pipelineWorkers: 1 })).toBe(MAX_NLM_THREADS);
    expect(nlmThreads({ ...base, cpus: 12, pipelineWorkers: 0 })).toBe(4); // a non-positive count is one worker
    // too short for stripes of 32 rows
    expect(nlmThreads({ ...base, height: 40, cpus: 12 })).toBe(1);
    // memory: each thread needs about 441 x width x 4 bytes (14 MB at 8000 px) and 40 MB besides
    expect(
      nlmThreads({
        width: 8000,
        height: 6000,
        cpus: 12,
        pipelineWorkers: 1,
        budgetBytes: 100 * 2 ** 20,
      }),
    ).toBe(1);
    expect(
      nlmThreads({
        width: 8000,
        height: 6000,
        cpus: 12,
        pipelineWorkers: 1,
        budgetBytes: 2 * 2 ** 30,
      }),
    ).toBe(4);
  });

  it('reads the machine when not told, never the environment, and can be fixed by the host', () => {
    const n = nlmThreads({ width: 3000, height: 2000 });
    expect(n).toBeGreaterThanOrEqual(1);
    expect(n).toBeLessThanOrEqual(MAX_NLM_THREADS);
    // the worker count comes in the request (registerCvSteps), never from the environment: `procs` passes a worker none
    const before = process.env['IMAGEPREP_PIPELINE_WORKERS'];
    try {
      process.env['IMAGEPREP_PIPELINE_WORKERS'] = '1';
      expect(nlmThreads({ width: 3000, height: 2000, cpus: 8, budgetBytes: 2 ** 40 })).toBe(3); // still 2 workers
      registerCvSteps(() => {}, undefined, undefined, { pipelineWorkers: 1 });
      expect(nlmThreads({ width: 3000, height: 2000, cpus: 8, budgetBytes: 2 ** 40 })).toBe(4);
      registerCvSteps(() => {}, undefined, undefined, { pipelineWorkers: 4 });
      expect(nlmThreads({ width: 3000, height: 2000, cpus: 8, budgetBytes: 2 ** 40 })).toBe(1);
      setNlmPipelineWorkers(-3); // not a count: two again
      expect(nlmThreads({ width: 3000, height: 2000, cpus: 8, budgetBytes: 2 ** 40 })).toBe(3);
    } finally {
      setNlmPipelineWorkers(2);
      if (before === undefined) delete process.env['IMAGEPREP_PIPELINE_WORKERS'];
      else process.env['IMAGEPREP_PIPELINE_WORKERS'] = before;
    }
    setNlmThreads(2);
    expect(nlmThreads({ width: 3000, height: 2000, cpus: 64 })).toBe(2);
    setNlmThreads(99);
    expect(nlmThreads({ width: 3000, height: 2000 })).toBe(MAX_NLM_THREADS);
  });
});

describe('cancellation', () => {
  const img = () => makeRaster(400, 300, 3, 'srgb', plane(400, 300, 3).slice());

  it('A-C05: a signal already aborted starts no thread', async () => {
    const c = new AbortController();
    c.abort();
    await expect(
      fastNlMeansThreaded(plane(64, 64, 1), 64, 64, 1, 10, { threads: 2, signal: c.signal }),
    ).rejects.toThrow(/cancelled/);
    expect(liveNlmThreads()).toBe(0);
  });

  it('A-C05: a cancel while the threads run ends them at once, with none left', async () => {
    const c = new AbortController();
    // Two threads are threads enough to cancel (four beside Vitest's two workers oversubscribe a small runner). That the
    // run ends "at once" is what the rejection says: a pass over 400 x 300 colour takes seconds, the abort comes at 30 ms,
    // and a run that finished would have resolved. No wall-clock bound: it flaked with the runner's speed.
    const run = nlmDenoise(img(), 50, { threads: 2, signal: c.signal });
    setTimeout(() => c.abort(), 30);
    await expect(run).rejects.toThrow(/cancelled/);
    expect(liveNlmThreads()).toBe(0);
  });

  it('A-C05: one thread is a thread too: a cancel is heard on a single stripe, and a short image works', async () => {
    const c = new AbortController();
    const run = fastNlMeansThreaded(plane(300, 120, 1), 300, 120, 1, 10, {
      threads: 1,
      signal: c.signal,
    });
    setTimeout(() => c.abort(), 20);
    await expect(run).rejects.toThrow(/cancelled/);
    expect(liveNlmThreads()).toBe(0);
    // under 64 rows and one thread: the thread's start costs little and the bytes are the same
    const src = plane(50, 40, 2);
    const once = await fastNlMeansThreaded(src, 50, 40, 2, 9, { threads: 1 });
    expect(Buffer.from(once).equals(Buffer.from(fastNlMeans(src, 50, 40, 2, 9)))).toBe(true);
  });

  it('A-C05: a thread that cannot be made ends the others and drops the abort listener', async () => {
    const c = new AbortController();
    let made = 0;
    const created: Worker[] = [];
    const run = fastNlMeansThreaded(plane(200, 200, 1), 200, 200, 1, 10, {
      threads: 3,
      signal: c.signal,
      createThread: (source, params) => {
        if (++made === 3) throw new Error('no more threads');
        const t = new Worker(source, { eval: true, workerData: params });
        created.push(t);
        return t;
      },
    });
    await expect(run).rejects.toThrow(/could not start a worker thread/);
    expect(made).toBe(3);
    expect(created).toHaveLength(2);
    expect(liveNlmThreads()).toBe(0);
    expect(getEventListeners(c.signal, 'abort')).toHaveLength(0);
  });

  it('A-C05: the registered body takes the job signal, and a finished job leaves no thread', async () => {
    setNlmThreads(2);
    const c = new AbortController();
    const body = CV_STEPS['denoise']!;
    const ctx = context({ signal: c.signal });
    const out = await body(makeRaster(60, 70, 3, 'srgb', plane(60, 70, 3)), ctx, {
      method: 'nlm',
      strength: 40,
    });
    expect(out.width).toBe(60);
    expect(liveNlmThreads()).toBe(0);
    c.abort();
    await expect(
      body(makeRaster(60, 70, 3, 'srgb', plane(60, 70, 3)), ctx, { method: 'nlm', strength: 40 }),
    ).rejects.toThrow(/cancelled/);
  });
});
