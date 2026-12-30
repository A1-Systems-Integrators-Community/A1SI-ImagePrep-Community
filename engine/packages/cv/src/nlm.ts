// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (C) 2000, Intel Corporation, all rights reserved.
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The weights and the sums are ported from OpenCV 5.1.0: modules/photo/src/fast_nlmeans_denoising_invoker.hpp,
// fast_nlmeans_denoising_invoker_commons.hpp and denoising.cpp. The notices are in engine/notices/texts/opencv.
//
// OpenCV's `fastNlMeansDenoising` (8-bit, one or two channels) and `fastNlMeansDenoisingColored`, after its
// `FastNlMeansDenoisingInvoker`: every patch distance is an exact integer sum of squared differences (7 x 7 template,
// 21 x 21 search window, reflect-101 border) and the weights come from OpenCV's table (the distance shifted by 6 bits,
// `round(19096 * exp(-d / (h^2 * cn)))`, zero below a thousandth). Integer sums are exact in any order, so the output
// is OpenCV's, sample for sample, and the loops are ordered for speed: per output row, per search offset, one pass
// along the row (the vertical sums of squared differences kept per offset and column, as OpenCV keeps them, updated by
// the row that enters and the row that leaves; a sliding sum along the row).
//
// Threads: the rows are independent, so the image is cut into stripes, one per worker thread, as OpenCV's
// `parallel_for_` does; each stripe starts its vertical sums from scratch and every output sample is the same integer
// computation, so **the output is byte-identical whatever the number of threads**. The bordered planes and the output
// are `SharedArrayBuffer`s: the threads share them, nothing is copied. A thread owns its column sums (441 ints per image
// column) and three rows of accumulators. The stripe kernel `nlmStripe` is self-contained (no import, no outer name) so
// the threads run its own source as an `eval` worker: no file to read, which the permission model of a `pipeline` worker
// would refuse. A cancel ends the threads at once (the main thread is free to hear it), a host kill ends the process.
import { availableParallelism, totalmem } from 'node:os';
import { Worker } from 'node:worker_threads';
import { StepError, lab8ToRgb, rgbToLab8 } from '@imageprep/pixels';
import { reflect101 } from '@imageprep/scoring';

const TEMPLATE = 7;
const SEARCH = 21;

/** The weight table: `almostDist -> weight` (OpenCV's `almost_dist2weight_`), for `cn` channels and filter `h`. */
export function nlmWeights(
  h: number,
  cn: number,
): { table: Int32Array; mult: number; shift: number } {
  const mult = Math.min(Math.floor(2147483647 / (SEARCH * SEARCH * 255)), 2147483647);
  const sq = TEMPLATE * TEMPLATE;
  let shift = 0;
  while (1 << shift < sq) shift++;
  const almostToActual = (1 << shift) / sq;
  const maxDist = 255 * 255 * cn;
  const almostMax = Math.trunc(maxDist / almostToActual + 1);
  const table = new Int32Array(almostMax);
  const hf = Math.fround(h);
  const denom = Math.fround(Math.fround(hf * hf) * cn);
  for (let d = 0; d < almostMax; d++) {
    const dist = d * almostToActual;
    let w = Math.exp(-dist / denom);
    if (Number.isNaN(w)) w = 1;
    let weight = roundHalfEven(mult * w);
    if (weight < 0.001 * mult) weight = 0;
    table[d] = weight;
  }
  return { table, mult, shift };
}

function roundHalfEven(v: number): number {
  const f = Math.floor(v);
  const d = v - f;
  return d > 0.5 || (d === 0.5 && (f & 1) === 1) ? f + 1 : f;
}

/** What one stripe needs: the shared bordered planes, the shared output, and the rows it owns. */
export interface StripeParams {
  planes: SharedArrayBuffer[];
  out: SharedArrayBuffer;
  width: number;
  cn: number;
  /** Width of the bordered planes. */
  ew: number;
  /** The rows [y0, y1) of the image this stripe writes. */
  y0: number;
  y1: number;
  table: Int32Array;
  shift: number;
}

/**
 * One stripe of rows. **Self-contained on purpose** (it is run as the source of an `eval` worker): it uses no import, no
 * module constant and no other function. The first row of the stripe builds the vertical sums from scratch, the next ones
 * update them by the row that enters and the row that leaves.
 */
export function nlmStripe(p: StripeParams): void {
  const TEMPLATE_ = 7;
  const SEARCH_ = 21;
  const tH = 3;
  const sH = 10;
  const border = 13;
  const { width, cn, ew, y0, y1, table, shift } = p;
  const planes = p.planes.map((b) => new Uint8Array(b));
  const out = new Uint8Array(p.out);
  const S = SEARCH_;
  const nCols = width + 2 * tH;
  const colX0 = border - tH;
  const colSums = new Int32Array(S * S * nCols);
  // sums over the 441 search positions: at most 441 x 19096 x 255 = 2,147,440,680, inside an int32
  const est = planes.map(() => new Int32Array(width));
  const wsum = new Int32Array(width);
  for (let i = y0; i < y1; i++) {
    for (const e of est) e.fill(0);
    wsum.fill(0);
    const rowC = border + i;
    for (let k = 0; k < S * S; k++) {
      const dy = Math.floor(k / S) - sH;
      const dx = (k % S) - sH;
      const base = k * nCols;
      if (i === y0) {
        colSums.fill(0, base, base + nCols);
        for (const ext of planes) {
          for (let ty = -tH; ty <= tH; ty++) {
            const a = (rowC + ty) * ew + colX0;
            const b = (rowC + ty + dy) * ew + colX0 + dx;
            for (let c = 0; c < nCols; c++) {
              const d = ext[a + c]! - ext[b + c]!;
              colSums[base + c] = colSums[base + c]! + d * d;
            }
          }
        }
      } else {
        const rIn = rowC + tH;
        const rOut = rowC - tH - 1;
        const aIn = rIn * ew + colX0;
        const bIn = (rIn + dy) * ew + colX0 + dx;
        const aOut = rOut * ew + colX0;
        const bOut = (rOut + dy) * ew + colX0 + dx;
        for (const ext of planes) {
          for (let c = 0; c < nCols; c++) {
            const din = ext[aIn + c]! - ext[bIn + c]!;
            const dout = ext[aOut + c]! - ext[bOut + c]!;
            colSums[base + c] = colSums[base + c]! + din * din - dout * dout;
          }
        }
      }
      let s = 0;
      for (let t = 0; t < TEMPLATE_; t++) s += colSums[base + t]!;
      const pRow = (rowC + dy) * ew + border + dx;
      const e0 = est[0]!;
      const p0 = planes[0]!;
      if (cn === 1) {
        for (let j = 0; j < width; j++) {
          if (j > 0) s += colSums[base + j + TEMPLATE_ - 1]! - colSums[base + j - 1]!;
          const w = table[s >> shift]!;
          e0[j] = e0[j]! + w * p0[pRow + j]!;
          wsum[j] = wsum[j]! + w;
        }
      } else {
        const e1 = est[1]!;
        const p1 = planes[1]!;
        for (let j = 0; j < width; j++) {
          if (j > 0) s += colSums[base + j + TEMPLATE_ - 1]! - colSums[base + j - 1]!;
          const w = table[s >> shift]!;
          e0[j] = e0[j]! + w * p0[pRow + j]!;
          e1[j] = e1[j]! + w * p1[pRow + j]!;
          wsum[j] = wsum[j]! + w;
        }
      }
    }
    const o = i * width * cn;
    for (let j = 0; j < width; j++) {
      const ws = wsum[j]!;
      const half = Math.floor(ws / 2);
      for (let c = 0; c < cn; c++) {
        const v = Math.floor((est[c]![j]! + half) / ws);
        out[o + j * cn + c] = v > 255 ? 255 : v;
      }
    }
  }
}

const tH = TEMPLATE >> 1;
const BORDER = (SEARCH >> 1) + tH;

export interface Prepared {
  planes: SharedArrayBuffer[];
  out: SharedArrayBuffer;
  ew: number;
  table: Int32Array;
  shift: number;
}

/** The reflect-101 bordered planes (one per channel) and the output, all shared. */
export function prepareNlm(
  src: Uint8Array,
  width: number,
  height: number,
  cn: number,
  h: number,
): Prepared {
  const ew = width + 2 * BORDER;
  const eh = height + 2 * BORDER;
  const xi = new Int32Array(ew);
  for (let x = 0; x < ew; x++) xi[x] = reflect101(x - BORDER, width);
  const planes: SharedArrayBuffer[] = [];
  for (let c = 0; c < cn; c++) {
    const buffer = new SharedArrayBuffer(ew * eh);
    const ext = new Uint8Array(buffer);
    for (let y = 0; y < eh; y++) {
      const so = reflect101(y - BORDER, height) * width;
      const eo = y * ew;
      for (let x = 0; x < ew; x++) ext[eo + x] = src[(so + xi[x]!) * cn + c]!;
    }
    planes.push(buffer);
  }
  const { table, shift } = nlmWeights(h, cn);
  return { planes, out: new SharedArrayBuffer(width * height * cn), ew, table, shift };
}

/**
 * Denoise an interleaved 8-bit image of `cn` (1 or 2) channels with one filter strength `h` (OpenCV's single-`h`
 * case: one weight for all channels), on this thread. The reference the threaded version equals byte for byte.
 */
export function fastNlMeans(
  src: Uint8Array,
  width: number,
  height: number,
  cn: 1 | 2,
  h: number,
): Uint8Array {
  const p = prepareNlm(src, width, height, cn, h);
  nlmStripe({ ...p, width, cn, y0: 0, y1: height });
  return new Uint8Array(p.out);
}

// ---- threads -----------------------------------------------------------------------------------------------------

let liveThreads = 0;
/** Threads started by `fastNlMeansThreaded` and not yet gone (a test of cancellation reads it). */
export const liveNlmThreads = (): number => liveThreads;

/** The most threads a job uses. */
export const MAX_NLM_THREADS = 4;
/** Fewest rows a stripe gets: a thread costs more than a few rows of work. */
const MIN_STRIPE_ROWS = 32;
/** What a worker thread weighs beside its column sums (V8 heap, stack, the `os` module). */
const THREAD_BASE_BYTES = 40 * 1024 * 1024;

export interface ThreadInputs {
  width: number;
  height: number;
  /** Cores of the machine (`os.availableParallelism()`). */
  cpus?: number;
  /** Pipeline workers that run jobs at the same time and share the cores (the host says in the request: `setNlmPipelineWorkers`; two until told). */
  pipelineWorkers?: number;
  /**
   * What the threads' own memory may take, in bytes: a worker's share of the machine's memory when absent (`os.freemem()`
   * is no guide on macOS, where it leaves out the cache).
   */
  budgetBytes?: number;
}

let pipelineWorkersSetting = 2;
/**
 * How many pipeline workers share the cores: the host tells the worker in its request (`registerCvSteps`), because the
 * host passes a worker no environment variable (`procs` scrubs it). Two until told.
 */
export function setNlmPipelineWorkers(n: number): void {
  pipelineWorkersSetting = Number.isInteger(n) && n > 0 ? n : 2;
}

let forcedThreads: number | null = null;
/** The host (or a test) fixes the thread count; `null` goes back to the rule below. */
export function setNlmThreads(n: number | null): void {
  forcedThreads = n === null ? null : Math.max(1, Math.min(MAX_NLM_THREADS, Math.floor(n)));
}

/**
 * How many threads one NLM pass uses: the cores less a quarter, shared by the pipeline workers, at most 4, further cut
 * so that the threads' own memory (a stripe's column sums, 441 ints per image column, and a base) stays within
 * `budgetBytes` (an eighth of the machine's memory per pipeline worker); one on a short image.
 */
export function nlmThreads(input: ThreadInputs): number {
  if (forcedThreads !== null) return forcedThreads;
  const cpus = input.cpus ?? availableParallelism();
  const workers = Math.max(1, input.pipelineWorkers ?? pipelineWorkersSetting);
  const byCores = Math.floor((cpus - Math.floor(cpus / 4)) / workers);
  const perThread = SEARCH * SEARCH * (input.width + 2 * tH) * 4 + THREAD_BASE_BYTES;
  const byMemory = Math.floor((input.budgetBytes ?? totalmem() / (workers * 8)) / perThread);
  const byRows = Math.floor(input.height / MIN_STRIPE_ROWS);
  return Math.max(1, Math.min(MAX_NLM_THREADS, byCores, byMemory, byRows));
}

/** The rows of each stripe: contiguous, nearly equal. */
export function stripeRows(height: number, stripes: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let s = 0; s < stripes; s++) {
    const y0 = Math.floor((height * s) / stripes);
    const y1 = Math.floor((height * (s + 1)) / stripes);
    if (y1 > y0) out.push([y0, y1]);
  }
  return out;
}

let source: string | null = null;
const workerSource = (): string =>
  (source ??= `const { parentPort, workerData } = require('node:worker_threads');
(${nlmStripe.toString()})(workerData);
parentPort.postMessage(1);`);

/** Run the stripes in worker threads; resolves when all are done, rejects (and ends them) on a cancel or a failure. */
async function runStripes(
  p: Prepared,
  width: number,
  cn: number,
  stripes: Array<[number, number]>,
  signal: AbortSignal | undefined,
  create: ThreadFactory,
): Promise<void> {
  const threads: Worker[] = [];
  let settle: (error?: Error) => void = () => {};
  const done = new Promise<void>((resolve, reject) => {
    let remaining = stripes.length;
    let finished = false;
    settle = (error?: Error) => {
      if (finished) return;
      finished = true;
      signal?.removeEventListener('abort', onAbort);
      void Promise.allSettled(threads.map((t) => t.terminate())).then(() =>
        error ? reject(error) : resolve(),
      );
    };
    const onAbort = () => settle(new StepError('The job was canceled.'));
    if (signal?.aborted) return settle(new StepError('The job was canceled.'));
    signal?.addEventListener('abort', onAbort, { once: true });
    for (const [y0, y1] of stripes) {
      const params: StripeParams = { ...p, width, cn, y0, y1 };
      let reported = false;
      let thread: Worker;
      try {
        thread = create(workerSource(), params);
      } catch {
        // the threads already started and the abort listener go with the failure
        return settle(new StepError('Non-local means could not start a worker thread.'));
      }
      liveThreads++;
      threads.push(thread);
      thread.once('message', () => {
        reported = true;
        if (--remaining === 0) settle();
      });
      thread.once('error', () =>
        settle(new StepError('Non-local means failed in a worker thread.')),
      );
      thread.once('exit', () => {
        liveThreads--;
        if (!reported) settle(new StepError('Non-local means ended in a worker thread.'));
      });
    }
  });
  await done;
}

/** How a thread is made: `new Worker(source, {eval: true, workerData})`; a test injects one that fails. */
export type ThreadFactory = (source: string, params: StripeParams) => Worker;
const defaultFactory: ThreadFactory = (source, params) =>
  new Worker(source, { eval: true, workerData: params });

export interface NlmOptions {
  /** Makes the threads (a test's failing factory). */
  createThread?: ThreadFactory;
  /** Threads to use; the rule of `nlmThreads` when absent. */
  threads?: number;
  signal?: AbortSignal;
}

/** `fastNlMeans` in worker threads: the same bytes, rows in stripes, planes shared. One thread runs on this one. */
export async function fastNlMeansThreaded(
  src: Uint8Array,
  width: number,
  height: number,
  cn: 1 | 2,
  h: number,
  options: NlmOptions = {},
): Promise<Uint8Array> {
  if (options.signal?.aborted) throw new StepError('The job was canceled.');
  const threads = options.threads ?? nlmThreads({ width, height });
  const stripes = stripeRows(height, Math.max(1, Math.min(MAX_NLM_THREADS, Math.floor(threads))));
  const p = prepareNlm(src, width, height, cn, h);
  // one stripe also runs in a thread, so the main thread stays free to hear a cancel
  await runStripes(p, width, cn, stripes, options.signal, options.createThread ?? defaultFactory);
  return new Uint8Array(p.out);
}

/**
 * OpenCV's `fastNlMeansDenoisingColored(rgb, None, h, hColor, 7, 21)`: linear-light 8-bit LAB (COLOR_LBGR2Lab), L
 * denoised with `h` and a, b together with `hColor`, then back; the two passes use the threads in turn.
 */
export async function fastNlMeansColored(
  rgb: Uint8Array,
  width: number,
  height: number,
  h: number,
  hColor: number,
  options: NlmOptions = {},
): Promise<Uint8Array> {
  const n = width * height;
  const l = new Uint8Array(n);
  const ab = new Uint8Array(n * 2);
  const lab = new Uint8Array(3);
  for (let i = 0, p = 0; i < n; i++, p += 3) {
    rgbToLab8(rgb[p]!, rgb[p + 1]!, rgb[p + 2]!, lab, 0, true);
    l[i] = lab[0]!;
    ab[i * 2] = lab[1]!;
    ab[i * 2 + 1] = lab[2]!;
  }
  const lOut = await fastNlMeansThreaded(l, width, height, 1, h, options);
  const abOut = await fastNlMeansThreaded(ab, width, height, 2, hColor, options);
  const out = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++)
    lab8ToRgb(lOut[i]!, abOut[i * 2]!, abOut[i * 2 + 1]!, out, i * 3, true);
  return out;
}
