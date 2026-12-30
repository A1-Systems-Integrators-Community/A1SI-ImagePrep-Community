// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The host's calls into the `pipeline` worker (`pipeline-worker.ts`). A worker's answer is an untrusted blob: it is
// validated here (zod) before anything reads it, and an error message from it never reaches a response.
import { readFile, stat } from 'node:fs/promises';
import { z } from 'zod';
import {
  HttpError,
  type RunIn,
  type TaskContext,
  type TaskRunIn,
  type WorkerInput,
} from '@imageprep/contract';
import type { ScoringPort } from '@imageprep/library-api';
import { getLimits } from '@imageprep/pixels';
import { ENGINE_NAME } from '@imageprep/scoring';
import {
  ORIGINAL_FILE,
  RASTER_FILE,
  type ProcessPayload,
  type RasterMeta,
} from './pipeline-worker.js';

let defaultFontPath: string | undefined;
/** The watermark font the host ships (the sidecar sets it at start); a request's own `fontPath` wins. */
export function setWorkerFontPath(file: string | undefined): void {
  defaultFontPath = file;
}

/** The staged input's and the output's names in the worker's folder. */
export const INPUT_NAME = 'input.bin';
export const OUTPUT_NAME = 'output.bin';

const testSchema = z
  .object({
    key: z.string().max(100),
    label: z.string().max(200),
    score: z.number().finite().nullable(),
    weight: z.number().finite(),
    skipped: z.literal(true).optional(),
  })
  .strict();

export const scoreAnswer = z
  .object({ score: z.number().finite().min(0).max(1), tests: z.array(testSchema).max(32) })
  .strict();
export type ScoreAnswer = z.infer<typeof scoreAnswer>;

const historyRow = z
  .object({
    operation: z.string().min(1).max(100),
    category: z.string().max(100),
    parameters: z.record(z.string(), z.unknown()),
    durationMs: z.number().int().min(0),
  })
  .strict();

const rasterMeta = z
  .object({
    width: z.number().int().positive().max(1_000_000),
    height: z.number().int().positive().max(1_000_000),
    channels: z.union([z.literal(3), z.literal(4)]),
  })
  .strict();

const storedValue = z.union([z.string().max(1000), z.number(), z.array(z.number()).max(64)]);

export const processAnswer = z
  .object({
    width: z.number().int().positive().max(1_000_000),
    height: z.number().int().positive().max(1_000_000),
    contentType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/tiff']),
    size: z.number().int().positive(),
    qualityUsed: z.number().nullable(),
    change: z.record(z.string(), z.unknown()).nullable(),
    orientation: z.number().int().min(1).max(8),
    recordOrientation: z.boolean(),
    sourceFormat: z.string().max(16),
    decodeRow: z
      .object({
        operation: z.string().min(1).max(100),
        parameters: z.record(z.string(), z.unknown()),
      })
      .strict()
      .nullable(),
    history: z.array(historyRow).max(200),
    score: z
      .object({ score: z.number().finite().min(0).max(1), tests: z.array(testSchema).max(32) })
      .strict()
      .nullable(),
    scoreApart: z.boolean().optional(),
    exif: z.record(z.string().max(100), storedValue),
    qualityMetrics: z.record(z.string(), z.unknown()).nullable(),
    skip: z.array(z.string().max(100)).max(64),
    seedKey: z.string().regex(/^[0-9a-f]{64}$/),
    raster: rasterMeta.nullable(),
    original: rasterMeta.nullable(),
  })
  .strict();

export type ProcessAnswer = z.infer<typeof processAnswer>;

/**
 * Scores `bytes` in a worker: the bytes are staged as the worker's input, which is all it can read. The in-process
 * scorer (`computeHeuristicScore`) must not run on the host's event loop: it decodes an untrusted file in a long
 * synchronous loop, and a crash there would take the app with it.
 */
export async function scoreInWorker(runIn: TaskRunIn, bytes: Uint8Array): Promise<ScoreAnswer> {
  const raw = await runIn(
    'pipeline',
    { op: 'score', input: INPUT_NAME },
    {
      inputs: [{ name: INPUT_NAME, data: bytes }],
    },
  );
  return scoreAnswer.parse(raw);
}

export interface ProcessRequest {
  /** The library file, staged by copy (never opened by the worker). */
  source: string;
  options: ProcessPayload['options'];
  /** See `ProcessPayload.steps`. */
  steps: ProcessPayload['steps'];
  organizationId: string;
  /** Asks for less than the task's cap (never more): the worker's cap and the admission estimate's budget. */
  memoryBytes?: number;
  maxFileBytes?: number;
  /** See `ProcessPayload.fontPath`. */
  fontPath?: string;
  /** The worker count the NLM threads share cores with (`ProcessPayload.pipelineWorkers`). */
  pipelineWorkers?: number;
  /** See `ProcessPayload.handed`. */
  handed?: ProcessPayload['handed'];
  /** `head` and `tail` split a job around the upscale step; see `ProcessPayload`. */
  phase?: 'full' | 'head' | 'tail';
  /** An original a module decoded: `source` is not read, `data` is staged instead. */
  decoded?: { data: Uint8Array; meta: NonNullable<ProcessPayload['decoded']> };
  seedKey?: string;
  skip?: readonly string[];
  /** Aborting it stops the worker (a cancel the body found itself, besides the task's own signal). */
  signal?: AbortSignal;
  /** Progress from the worker as `index / steps` (each step's place in the whole list). */
  onProgress?: (fraction: number) => void;
  /** `tail`: the raster to resume from (staged as the input) and the original for the quality check. */
  tail?: {
    raster: Uint8Array;
    meta: RasterMeta;
    original?: { data: Uint8Array; meta: RasterMeta };
  };
  /** `head`: receives the raster file (and the original's) the worker wrote. */
  onHandoff?: (files: { raster: Buffer; original: Buffer | null }) => void;
}

/** The most an output file may be, whatever the pixel limit says. */
export const MAX_OUTPUT_BYTES = 1024 ** 3;

/**
 * What an encoded output of the largest image the app accepts can weigh: eight bytes a pixel (a lossless 16-bit RGBA
 * is the worst case) and a megabyte of metadata, never past `MAX_OUTPUT_BYTES`. A worker has no OS confinement:
 * the host does not read a file it wrote past this.
 */
export const outputCapBytes = (): number =>
  Math.min(MAX_OUTPUT_BYTES, getLimits().maxPixels * 8 + 1024 ** 2);

/**
 * Runs one image through the pipeline in a worker; returns what it reported and the encoded output.
 *
 * The pre-admission budget is the task's real worker cap (`ctx.memoryBytes`, or less if the request asks): a job
 * planned above it is refused before anything is decoded, with the cap that would have killed it.
 */
export async function processInWorker(
  ctx: Pick<TaskContext, 'runIn' | 'memoryBytes'>,
  request: ProcessRequest,
): Promise<{ answer: ProcessAnswer; output: Buffer }> {
  const memoryBytes = Math.min(ctx.memoryBytes, request.memoryBytes ?? ctx.memoryBytes);
  const phase = request.phase ?? 'full';
  let output: Buffer | null = null;
  const handoff: { raster: Buffer | null; original: Buffer | null } = {
    raster: null,
    original: null,
  };
  const payload: ProcessPayload = {
    op: 'process',
    phase,
    input: INPUT_NAME,
    output: OUTPUT_NAME,
    options: request.options,
    steps: request.steps,
    organizationId: request.organizationId,
    memoryBytes,
    ...(request.maxFileBytes !== undefined ? { maxFileBytes: request.maxFileBytes } : {}),
    ...((request.fontPath ?? defaultFontPath) !== undefined
      ? { fontPath: request.fontPath ?? defaultFontPath }
      : {}),
    ...(request.pipelineWorkers !== undefined ? { pipelineWorkers: request.pipelineWorkers } : {}),
    ...(request.handed ? { handed: request.handed } : {}),
    ...(request.decoded ? { decoded: request.decoded.meta } : {}),
    ...(request.seedKey !== undefined ? { seedKey: request.seedKey } : {}),
    ...(request.skip ? { skip: request.skip } : {}),
    ...(request.tail
      ? {
          raster: request.tail.meta,
          ...(request.tail.original
            ? { original: { name: ORIGINAL_FILE, ...request.tail.original.meta } }
            : {}),
        }
      : {}),
  };
  const inputs: WorkerInput[] = request.tail
    ? [
        { name: INPUT_NAME, data: request.tail.raster },
        ...(request.tail.original
          ? [{ name: ORIGINAL_FILE, data: request.tail.original.data }]
          : []),
      ]
    : request.decoded
      ? [{ name: INPUT_NAME, data: request.decoded.data }]
      : [{ name: INPUT_NAME, source: request.source, maxBytes: request.maxFileBytes }];
  const readCapped = async (file: string): Promise<Buffer> => {
    // size first: a worker can write a file of any length, and a read takes it all into the host's memory
    const info = await stat(file);
    if (!info.isFile() || info.size > outputCapBytes()) {
      throw new Error('the worker wrote an output over its limit');
    }
    return readFile(file);
  };
  const raw = await ctx.runIn('pipeline', payload, {
    memoryBytes,
    ...(request.signal ? { signal: request.signal } : {}),
    ...(request.onProgress ? { onProgress: request.onProgress } : {}),
    inputs,
    collect: async (file) => {
      if (phase === 'head') {
        handoff.raster = await readCapped(file(RASTER_FILE));
        if (request.options['quality_validation']) {
          handoff.original = await readCapped(file(ORIGINAL_FILE));
        }
        return;
      }
      output = await readCapped(file(OUTPUT_NAME));
    },
  });
  const answer = processAnswer.parse(raw);
  if (phase === 'head') {
    const r = handoff.raster;
    const meta = answer.raster;
    if (!r || !meta || r.length !== meta.width * meta.height * meta.channels) {
      throw new Error('the worker reported a raster it did not write');
    }
    request.onHandoff?.({ raster: r, original: handoff.original });
    return { answer, output: Buffer.alloc(0) };
  }
  if (output === null || (output as Buffer).length !== answer.size) {
    throw new Error('the worker reported an output it did not write');
  }
  return { answer, output };
}

/** How many sync scores may wait behind the one running (each holds up to 25 MB of a file). */
export const MAX_WAITING_SCORES = 8;

/**
 * The sync score route's scorer (`POST /images/{id}/score/`): a worker per request, **one at a time** (a second asks
 * for another worker's worth of memory on a machine the queue's workers share), bounded in time and memory. A
 * request past `MAX_WAITING_SCORES` waiting is
 * refused 429 (`accepted.json` A-J08) instead of queueing without end.
 */
export function workerScoring(
  runIn: RunIn,
  limits: { deadlineMs?: number; memoryBytes?: number; maxWaiting?: number } = {},
): ScoringPort {
  let tail: Promise<unknown> = Promise.resolve();
  let inFlight = 0;
  const maxInFlight = 1 + (limits.maxWaiting ?? MAX_WAITING_SCORES);
  return {
    engineName: ENGINE_NAME,
    async score(data) {
      if (inFlight >= maxInFlight) {
        throw new HttpError(429, null, 'Scoring is busy. Try again in a moment.');
      }
      inFlight += 1;
      const run = tail.then(() =>
        scoreInWorker(
          (kind, payload, extra) =>
            runIn(kind, payload, {
              deadlineMs: limits.deadlineMs ?? 60_000,
              memoryBytes: limits.memoryBytes ?? 2 * 1024 ** 3,
              ...extra,
            }),
          data,
        ),
      );
      tail = run.catch(() => undefined);
      try {
        return await run;
      } finally {
        inFlight -= 1;
      }
    },
  };
}
