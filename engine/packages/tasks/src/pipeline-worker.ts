// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The `pipeline` worker's operations: what runs in the child process. The child decodes untrusted
// bytes, so it holds nothing but its own private folder: the host staged the input there (`RunLimits.inputs`: a copy
// made from one descriptor, never a library path), and the answer is a small JSON value plus files the host collects.
//
// - `score`: the AI-detection score of the staged file (`images.scoring.compute_heuristic_score`).
// - `process`: decode (or take what a module's child decoded), run the pipeline for the job's options, write the
//   encoded output to `output`, and read what the stored row needs from it (its score and its EXIF), all in this
//   child. A job that upscales is split around that step (`phase` `head` then `tail`): a worker cannot start the
//   `upscale` child, so the host runs the step between the two calls and the raster travels through files.
// - `thumbnails`: the 96, 200 and 400 px WebP files of an image (or of what a module's child decoded).
//
// **No secret is in a worker**: the environment is cleared and the host sends none.
//
// The modules are given to `pipelineHandler`: each registers its steps once, sets up its per-image state
// (`prepare`) and may name steps to skip (`skipSteps`).
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import type { WorkerContext, WorkerHandler } from '@imageprep/procs';
import { fileExif, type StoredValue } from '@imageprep/exif';
import {
  admit,
  composePipeline,
  configureSharp,
  contractSpace,
  createRng,
  decode,
  getLimits,
  jobColourSpace,
  makeRaster,
  probe,
  profileBytes,
  runPipeline,
  setFontPath,
  StepError,
  thumbnailsFromFile,
  thumbnailsFromRaster,
  type HistoryEntry,
  type Options,
  type PipelineContext,
  type PipelineStep,
  type Raster,
} from '@imageprep/pixels';
import { computeHeuristicScore, sharpCodec } from '@imageprep/scoring';
import type { DecodeRow, PipelineModule, WorkingSpace } from './modules.js';
import { registerWorkerSteps } from './worker-steps.js';

/** A name in the worker's folder: a plain file name, never a path. */
const FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function stagedPath(name: unknown, folder: string = process.cwd()): string {
  if (typeof name !== 'string' || !FILE_NAME.test(name)) throw new Error('bad file name');
  return path.join(folder, name);
}

/** An original a module's child decoded: the staged input is its `data`, `info` the module's description of that. */
export interface DecodedSource {
  /** The module's id. */
  by: string;
  info: Record<string, unknown>;
  space: WorkingSpace;
}

/** A raster the host holds between `head` and `tail`: interleaved 8-bit samples in the job's working space. */
export interface RasterMeta {
  width: number;
  height: number;
  channels: 3 | 4;
}

export interface ProcessPayload {
  op: 'process';
  /** `full` (default) runs everything; `head` stops before the `upscale` step; `tail` resumes after it. */
  phase?: 'full' | 'head' | 'tail';
  /** The staged input's name: the encoded file, what a module decoded, or (tail) the upscaled raster. */
  input: string;
  /** The output's name, written in the worker's folder (`full` and `tail`). */
  output: string;
  /** The job's options (`options_snapshot`). */
  options: Options;
  /** The names of all the job's steps, as the host composed them: the worker must come to the same (`STEPS_DIFFER`). */
  steps: readonly string[];
  organizationId: string;
  /** The worker's memory cap, for the pre-admission estimate. */
  memoryBytes: number;
  /** The largest input accepted. */
  maxFileBytes?: number;
  /**
   * The watermark font's absolute path. A bundled worker cannot find the font by its own location, so the host (which
   * knows where the packaged app keeps it) says; its folder must be one of the kind's read paths.
   */
  fontPath?: string;
  /** How many pipeline workers share the cores (the NLM threads' count; a worker has no environment). */
  pipelineWorkers?: number;
  decoded?: DecodedSource;
  /** What each module's host half hands its worker half, by module id. */
  handed?: Readonly<Record<string, unknown>>;
  /** `tail`: what `head` said. */
  seedKey?: string;
  skip?: readonly string[];
  raster?: RasterMeta;
  original?: { name: string } & RasterMeta;
}

export interface ScoreOut {
  score: number;
  tests: {
    key: string;
    label: string;
    score: number | null;
    weight: number;
    skipped?: true;
  }[];
}

export interface HistoryOut {
  operation: string;
  category: string;
  parameters: Record<string, unknown>;
  durationMs: number;
}

export interface ProcessAnswer {
  width: number;
  height: number;
  contentType: string;
  /** The encoded output's size in bytes. */
  size: number;
  qualityUsed: number | null;
  /** The decode: the `input_mode_convert` row's parameters, the source's EXIF orientation and format. */
  change: Record<string, unknown> | null;
  orientation: number;
  recordOrientation: boolean;
  sourceFormat: string;
  /** The history row of an original a module decoded. */
  decodeRow: DecodeRow | null;
  history: HistoryOut[];
  /** The output's AI-detection score; null when scoring failed (best effort). */
  score: ScoreOut | null;
  /** `score` is null because the host is to score the output in another worker (`SCORE_APART_PIXELS`). */
  scoreApart?: boolean;
  /** The output's EXIF as stored (`{}` when none or unreadable). */
  exif: Record<string, StoredValue>;
  qualityMetrics: Record<string, unknown> | null;
  /** `head`: the steps a module skipped, and what `tail` needs. */
  skip: string[];
  seedKey: string;
  /** `head`: the raster written to `raster.raw` (and the original to `original.raw`). */
  raster: RasterMeta | null;
  original: RasterMeta | null;
}

/**
 * An output of more pixels than this is scored by the host in a worker of its own: the encoder's memory
 * stays with its process (at 50 MP, over a gigabyte for AVIF), and scoring the output decodes it again on top.
 */
export const SCORE_APART_PIXELS = 12_000_000;

/** The failure of a picture whose job the worker would run with other steps than the host's: one of them lacks a module. */
export const STEPS_DIFFER =
  'The app and its image worker do not have the same processing steps. Install the app again.';

export const RASTER_FILE = 'raster.raw';
export const ORIGINAL_FILE = 'original.raw';

function readStaged(name: unknown, folder: string, max?: number): Uint8Array {
  const file = stagedPath(name, folder);
  const size = statSync(file).size;
  if (max !== undefined && size > max) throw new Error('the input is larger than its limit');
  return readFileSync(file);
}

let collect: (() => void) | null = null;

/**
 * A full garbage collection, between steps and before the output is read back. A raster is memory outside
 * V8's heap, so V8 is slow to free the dead ones: at 50 MP they held over a gigabyte into the encode.
 */
export function collectGarbage(): void {
  if (!collect) {
    setFlagsFromString('--expose-gc');
    collect = runInNewContext('gc') as () => void;
  }
  collect();
}

let configured = false;
const registeredModules = new WeakSet<PipelineModule>();

function setup(
  payload: { pipelineWorkers?: number; fontPath?: string },
  modules: readonly PipelineModule[],
): void {
  configureSharp();
  const steps =
    payload.pipelineWorkers !== undefined ? { pipelineWorkers: payload.pipelineWorkers } : {};
  if (!configured) {
    configured = true;
    registerWorkerSteps(steps);
  }
  // a module's steps are registered once per process, whichever handler first met the module
  for (const m of modules) {
    if (registeredModules.has(m)) continue;
    registeredModules.add(m);
    m.registerSteps?.(steps);
  }
  if (payload.fontPath !== undefined) {
    if (typeof payload.fontPath !== 'string' || !path.isAbsolute(payload.fontPath)) {
      throw new Error('bad font path');
    }
    setFontPath(payload.fontPath);
  }
}

/** A raster read back from the bytes the host handed over (exactly `width x height x channels`). */
function rasterFrom(bytes: Uint8Array, meta: RasterMeta, options: Options): Raster {
  if (bytes.length !== meta.width * meta.height * meta.channels) {
    throw new Error('the raster is not as long as its header says');
  }
  const space = jobColourSpace(options);
  const raster = makeRaster(meta.width, meta.height, meta.channels, contractSpace(space), bytes);
  return { ...raster, icc: profileBytes(space) };
}

/** What a stored row needs of the encoded output, read in this child; each is best effort. */
async function inspectOutput(
  bytes: Uint8Array,
  ctx: WorkerContext,
  withScore: boolean,
): Promise<{ score: ScoreOut | null; exif: Record<string, StoredValue> }> {
  let score: ScoreOut | null = null;
  try {
    if (!withScore) return { score, exif: fileExifOf(bytes) };
    const r = await computeHeuristicScore(bytes, {
      codec: sharpCodec,
      signal: ctx.signal,
      log: ctx.log,
    });
    score = { score: r.score, tests: r.tests as ScoreOut['tests'] };
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    ctx.log('Could not score the output');
  }
  return { score, exif: fileExifOf(bytes) };
}

/** EXIF extraction is best-effort. */
function fileExifOf(bytes: Uint8Array): Record<string, StoredValue> {
  try {
    return fileExif(bytes);
  } catch {
    return {};
  }
}

const historyOf = (rows: readonly HistoryEntry[]): HistoryOut[] =>
  rows.map((h) => ({
    operation: h.operation,
    category: h.category,
    parameters: h.parameters,
    durationMs: h.durationMs,
  }));

/** What makes the raster of an original that a module decoded in the host: the module's worker half. */
function finisherOf({ by, info, space }: DecodedSource, modules: readonly PipelineModule[]) {
  const module = modules.find((m) => m.id === by);
  if (!module?.finish) throw new Error('no module finishes this source');
  const { maxPixels, maxDimension } = getLimits();
  return (data: Uint8Array) =>
    module.finish!({ data, info, space, limits: { maxPixels, maxDimension } });
}

async function processOp(
  payload: ProcessPayload,
  ctx: WorkerContext,
  folder: string,
  modules: readonly PipelineModule[],
): Promise<ProcessAnswer> {
  setup(payload, modules);
  const phase = payload.phase ?? 'full';
  const options = payload.options;
  const plans = modules.flatMap((m) => (m.plan ? [m.plan] : []));
  const all = composePipeline(options, plans);
  // a step that one of the two does not know would be skipped without a word
  const names = all.map((s) => s.name);
  if (JSON.stringify(payload.steps) !== JSON.stringify(names)) throw new StepError(STEPS_DIFFER);
  // (let go once the pixels are decoded: the file is not needed again)
  let bytes: Uint8Array | undefined = readStaged(
    payload.input,
    folder,
    phase === 'tail' ? undefined : payload.maxFileBytes,
  );

  let raster: Raster;
  let change: Record<string, unknown> | null = null;
  let orientation = 1;
  let recordOrientation = false;
  let sourceFormat = '';
  let decodeRow: DecodeRow | null = null;
  let seedKey: string;
  if (phase === 'tail') {
    if (!payload.raster || !payload.seedKey) throw new Error('a tail needs its raster and seed');
    raster = rasterFrom(bytes, payload.raster, options);
    seedKey = payload.seedKey;
  } else if (payload.decoded) {
    const finished = await finisherOf(payload.decoded, modules)(bytes);
    raster = finished.raster;
    decodeRow = finished.row ?? null;
    admit(raster.width, raster.height, options, payload.memoryBytes, plans);
    // the seed is the original's content: the host sends its hash with the pixels
    if (!payload.seedKey) throw new Error('a decoded source needs its seed');
    seedKey = payload.seedKey;
  } else {
    // Pre-admission: the header's size and the planned peak, before a pixel is decoded (`limits.check_*`)
    const head = await probe(bytes, payload.maxFileBytes);
    admit(head.width, head.height, options, payload.memoryBytes, plans);
    const decoded = await decode(bytes, jobColourSpace(options));
    raster = decoded.raster;
    change = decoded.change;
    orientation = decoded.orientation;
    recordOrientation = decoded.recordOrientation;
    sourceFormat = decoded.format;
    seedKey = createHash('sha256').update(bytes).digest('hex');
  }

  // eslint-disable-next-line no-useless-assignment -- so the collector may free it
  bytes = undefined;

  const upscaleAt = names.indexOf('upscale');
  const split = phase !== 'full';
  if (split && upscaleAt < 0) throw new Error('this job has no upscale step to split at');

  const skip = new Set<string>(phase === 'tail' ? (payload.skip ?? []) : []);
  if (phase !== 'tail') {
    for (const m of modules) {
      const dropped = await m.skipSteps?.({
        raster,
        steps: all,
        options,
        signal: ctx.signal,
        log: ctx.log,
      });
      for (const name of dropped ?? []) skip.add(name);
    }
  }
  const context: PipelineContext = {
    signal: ctx.signal,
    log: ctx.log,
    seedKey,
    organizationId: payload.organizationId,
    sourceUpright: true,
    sourceOrientation: orientation,
    rng: createRng(seedKey),
    taskStartedMs: Date.now(),
  };
  for (const m of modules) {
    m.prepare?.({
      context,
      options,
      organizationId: payload.organizationId,
      handed: payload.handed?.[m.id],
    });
  }

  // Quality validation compares with the decoded original: a copy, since the chain's steps change rasters in place
  let originalMeta: RasterMeta | null = null;
  if (options['quality_validation']) {
    if (phase === 'tail') {
      if (!payload.original) throw new Error('a tail needs its original');
      context.originalImage = rasterFrom(
        readStaged(payload.original.name, folder),
        payload.original,
        options,
      );
    } else {
      context.originalImage = { ...raster, data: (raster.data as Uint8Array).slice() };
      if (phase === 'head') {
        writeFileSync(stagedPath(ORIGINAL_FILE, folder), context.originalImage.data as Uint8Array, {
          flag: 'wx',
          mode: 0o600,
        });
        originalMeta = {
          width: raster.width,
          height: raster.height,
          channels: raster.channels as 3 | 4,
        };
      }
    }
  }

  // The steps to run here, each with its place in the whole list (the host names it on the job from the progress)
  let run = all.map((step, index) => ({ step, index })).filter(({ step }) => !skip.has(step.name));
  if (phase === 'head') run = run.filter(({ index }) => index < upscaleAt);
  if (phase === 'tail') run = run.filter(({ index }) => index > upscaleAt);
  const total = all.length;
  const marked: PipelineStep[] = run.map(({ step, index }) => ({
    name: step.name,
    category: step.category,
    run: async (r, c) => {
      // Most steps hold the thread until they are done
      await ctx.progress(index / total);
      // the quality check was the last reader of the decoded original
      if (step.name === 'format_conversion') c.originalImage = undefined;
      collectGarbage();
      return step.run(r, c);
    },
  }));
  // the runner holds the raster it is on; holding the decoded one here as well would keep it to the end
  const running = runPipeline(raster, marked, context);
  // eslint-disable-next-line no-useless-assignment -- so the collector may free it
  raster = undefined as unknown as Raster;
  const result = await running;

  if (phase === 'head') {
    const out = result.raster;
    writeFileSync(stagedPath(RASTER_FILE, folder), out.data as Uint8Array, {
      flag: 'wx',
      mode: 0o600,
    });
    return {
      width: out.width,
      height: out.height,
      contentType: 'image/png',
      size: 1,
      qualityUsed: null,
      change,
      orientation,
      recordOrientation,
      sourceFormat,
      decodeRow,
      history: historyOf(result.history),
      score: null,
      exif: {},
      qualityMetrics: null,
      skip: [...skip],
      seedKey,
      raster: { width: out.width, height: out.height, channels: out.channels as 3 | 4 },
      original: originalMeta,
    };
  }

  if (!result.encoded) throw new Error('the pipeline produced no output');
  const output = stagedPath(payload.output, folder);
  writeFileSync(output, result.encoded.bytes, { flag: 'wx', mode: 0o600 });
  // reading the output back decodes it again: the pipeline's own pixels go first
  const { width, height } = result.raster;
  (result as { raster?: Raster }).raster = undefined;
  context.originalImage = undefined;
  collectGarbage();
  const scoreApart = width * height > SCORE_APART_PIXELS;
  const inspected = await inspectOutput(result.encoded.bytes, ctx, !scoreApart);
  return {
    width,
    height,
    contentType: result.encoded.contentType,
    size: result.encoded.bytes.length,
    qualityUsed: context.qualityUsed ?? null,
    change,
    orientation,
    recordOrientation,
    sourceFormat,
    decodeRow,
    history: historyOf(result.history),
    score: inspected.score,
    ...(scoreApart ? { scoreApart } : {}),
    exif: inspected.exif,
    qualityMetrics: (context.qualityMetrics as Record<string, unknown> | undefined) ?? null,
    skip: [...skip],
    seedKey,
    raster: null,
    original: null,
  };
}

async function scoreOp(payload: { input: string }, ctx: WorkerContext, folder: string) {
  configureSharp();
  const bytes = readStaged(payload.input, folder);
  const { score, tests } = await computeHeuristicScore(bytes, {
    codec: sharpCodec,
    signal: ctx.signal,
    log: ctx.log,
  });
  return { score, tests };
}

export interface ThumbnailsPayload {
  op: 'thumbnails';
  input: string;
  maxFileBytes?: number;
  decoded?: DecodedSource;
}

export interface ThumbnailsAnswer {
  thumbnails: { size: number; width: number; height: number; file: string }[];
}

/** The error a worker sends when it cannot finish what a module decoded: the host asks the module again. */
export const NOT_DECODED = 'not_decoded';

async function thumbnailsOp(
  payload: ThumbnailsPayload,
  folder: string,
  modules: readonly PipelineModule[],
): Promise<ThumbnailsAnswer> {
  configureSharp();
  const bytes = readStaged(payload.input, folder, payload.maxFileBytes);
  let thumbs;
  if (payload.decoded) {
    const finish = finisherOf(payload.decoded, modules);
    let raster: Raster;
    try {
      ({ raster } = await finish(bytes));
    } catch (error) {
      throw Object.assign(new Error('The picture could not be decoded.', { cause: error }), {
        code: NOT_DECODED,
      });
    }
    thumbs = await thumbnailsFromRaster(raster);
  } else {
    thumbs = await thumbnailsFromFile(bytes);
  }
  const out: ThumbnailsAnswer['thumbnails'] = [];
  for (const t of thumbs) {
    const file = `thumb-${t.size}.webp`;
    writeFileSync(stagedPath(file, folder), t.bytes, { flag: 'wx', mode: 0o600 });
    out.push({ size: t.size, width: t.width, height: t.height, file });
  }
  return { thumbnails: out };
}

/** The worker's handler; `folder` is its working folder (its cwd), a parameter so tests can run it in-process. */
export function pipelineHandler(
  folder: string = process.cwd(),
  // the modules' worker halves (composed by the sidecar's worker entry)
  modules: readonly PipelineModule[] = [],
): WorkerHandler {
  const handler: WorkerHandler = async (raw, ctx) => {
    const payload = (raw ?? {}) as { op?: unknown };
    switch (payload.op) {
      case 'score':
        return scoreOp(payload as { input: string }, ctx, folder);
      case 'process':
        return processOp(payload as ProcessPayload, ctx, folder, modules);
      case 'thumbnails':
        return thumbnailsOp(payload as ThumbnailsPayload, folder, modules);
      default:
        throw new Error('unknown op');
    }
  };
  return async (raw, ctx) => {
    try {
      return await handler(raw, ctx);
    } catch (error) {
      // A refusal this package wrote carries a code, and the host shows only such text: a library's own message (a
      // file system error, sharp's) names paths and stays in the worker.
      if (error instanceof StepError) {
        const code = (error as { code?: unknown }).code;
        throw Object.assign(new Error(error.message), {
          code:
            typeof code === 'string' && /^[a-z][a-z0-9_]{0,47}$/.test(code) ? code : 'step_refused',
        });
      }
      throw error;
    }
  };
}
