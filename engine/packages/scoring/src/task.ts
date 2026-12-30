// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The scoring task bodies as plain functions over injected seams, which
// the `tasks` package registers with `jobs` (`defineTask(SCORE_IMAGE_TASK, ...)`). Every row is loaded within the
// organization the task was given: a foreign or deleted image is "not found".

import type { Codec } from './codec.js';
import { ENGINE_NAME, computeHeuristicScore, type TestResult } from './score.js';
import type { ExifSummarizer } from './exif-tags.js';

/** The tasks' registrations: name, queue and time limits (the retry policy on I/O errors is `jobs`' to apply). */
export const SCORE_IMAGE_TASK = {
  name: 'images.score_image',
  queue: 'pipeline',
  softTimeLimitSeconds: 120,
  timeLimitSeconds: 150,
} as const;
export const SCORE_BATCH_TASK = {
  name: 'images.score_batch',
  queue: 'quick',
  softTimeLimitSeconds: 30,
  timeLimitSeconds: 45,
} as const;

export interface ScoreStore {
  /** The image of that organization that is not deleted, or null; `notScored` says why its file is not one to score. */
  findImage(
    imageId: string,
    organizationId: string,
  ): Promise<{ key: string; notScored?: string } | null>;
  /** The file's bytes; refuses a file over the size limit before reading it. */
  readFile(key: string): Promise<Uint8Array>;
  saveScore(
    imageId: string,
    organizationId: string,
    result: { score: number; engine: string; details: TestResult[]; updatedAt: Date },
  ): Promise<void>;
}

/** What scores the bytes: in-process by default, or in a worker child (`tasks`), which the file's bytes are untrusted for. */
export type ScoreCompute = (
  bytes: Uint8Array,
  ctx: Pick<TaskContext, 'signal' | 'log'>,
) => Promise<{ score: number; tests: TestResult[] }>;

export interface ScoreDeps {
  store: ScoreStore;
  /** The decoder for the in-process score; not needed when `compute` is given. */
  codec?: Codec;
  /**
   * Replaces the in-process `computeHeuristicScore`. The engine's tasks give one that runs the score in a `procs`
   * worker: the stored file is decoded by a child that can be killed, never by the host.
   */
  compute?: ScoreCompute;
  summarizeExif?: ExifSummarizer;
  /** The upload formats and size limits, from the header, before anything is decoded (`open_image_checked`). */
  checkImage?: (bytes: Uint8Array) => Promise<void> | void;
  now?: () => Date;
}

export interface TaskContext {
  signal: AbortSignal;
  log(message: string): void;
}

export type ScoreImageResult =
  | { status: 'success'; image_id: string; score: number; engine: string }
  | { status: 'skipped'; image_id: string; reason: string }
  | { status: 'failed'; image_id: string; error: string };

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export async function scoreImage(
  deps: ScoreDeps,
  args: { imageId: string; organizationId: string },
  ctx: TaskContext,
): Promise<ScoreImageResult> {
  const { imageId, organizationId } = args;
  const image = await deps.store.findImage(imageId, organizationId);
  if (!image) {
    ctx.log(`Image ${imageId} not found for scoring`);
    return { status: 'failed', image_id: imageId, error: 'Image not found' };
  }
  if (!image.key) return { status: 'failed', image_id: imageId, error: 'No file available' };
  if (image.notScored) return { status: 'skipped', image_id: imageId, reason: image.notScored };
  let bytes: Uint8Array;
  try {
    bytes = await deps.store.readFile(image.key);
  } catch (error) {
    return { status: 'failed', image_id: imageId, error: message(error) };
  }
  const started = Date.now();
  let result;
  try {
    await deps.checkImage?.(bytes);
    if (deps.compute) {
      result = await deps.compute(bytes, ctx);
    } else {
      if (!deps.codec) throw new TypeError('scoreImage needs a codec or a compute function');
      result = await computeHeuristicScore(bytes, {
        codec: deps.codec,
        ...(deps.summarizeExif ? { summarizeExif: deps.summarizeExif } : {}),
        signal: ctx.signal,
        log: ctx.log,
      });
    }
  } catch (error) {
    if (ctx.signal.aborted) throw error; // the soft time limit is never swallowed
    return { status: 'failed', image_id: imageId, error: message(error) };
  }
  await deps.store.saveScore(imageId, organizationId, {
    score: result.score,
    engine: ENGINE_NAME,
    details: result.tests,
    updatedAt: (deps.now ?? (() => new Date()))(),
  });
  ctx.log(
    `Image ${imageId} scored ${result.score.toFixed(4)} (${ENGINE_NAME}) in ${Date.now() - started}ms`,
  );
  return { status: 'success', image_id: imageId, score: result.score, engine: ENGINE_NAME };
}

export interface BatchScoreDeps {
  /** The ids of the batch's images that are not deleted and belong to the batch's organization; null when the batch is not that organization's. */
  imageIds(batchId: string, organizationId: string): Promise<string[] | null>;
  enqueue(imageId: string, organizationId: string): Promise<unknown>;
}

export type ScoreBatchResult =
  | { status: 'dispatched'; batch_id: string; dispatched: number }
  | { status: 'skipped'; batch_id: string; dispatched: 0 }
  | { status: 'failed'; batch_id: string; error: string };

export async function scoreBatch(
  deps: BatchScoreDeps,
  args: { batchId: string; organizationId: string },
  ctx: Pick<TaskContext, 'log'>,
): Promise<ScoreBatchResult> {
  const ids = await deps.imageIds(args.batchId, args.organizationId);
  if (ids === null) {
    ctx.log(`Batch ${args.batchId} not found for scoring`);
    return { status: 'failed', batch_id: args.batchId, error: 'Batch not found' };
  }
  if (ids.length === 0) return { status: 'skipped', batch_id: args.batchId, dispatched: 0 };
  for (const id of ids) await deps.enqueue(id, args.organizationId);
  ctx.log(`Dispatched ${ids.length} scoring tasks for batch ${args.batchId}`);
  return { status: 'dispatched', batch_id: args.batchId, dispatched: ids.length };
}
