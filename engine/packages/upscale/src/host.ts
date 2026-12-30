// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The upscale step as the pipeline sees it: limits
// first, then the plan (model, or Lanczos with a reason), then one `upscale` worker that does the work, its folder
// holding the raster in and out. The host never runs the model itself. A cancel (the job's, through the signal or
// the tile callback) stops the worker and keeps nothing; the time limit is the worker's deadline and fails the image,
// never a silent Lanczos; a worker that failed or crashed on the model is answered with Lanczos and `model_failed`.
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SUPPORTED_SCALES, StepError, checkUpscaleLimits, type Raster } from '@imageprep/pixels';
import {
  ProcError,
  awake,
  makeSafeWorkDir,
  realPath,
  removeWorkDir,
  runWorker,
} from '@imageprep/procs';
import { REASONS, planUpscale, type ReasonCode } from './estimate.js';
import type { CalibrateReply, UpscaleReply, UpscaleRequest } from './handler.js';
import { MODEL_SHA256 } from './model.js';
import { TaskCancelled } from './progress.js';
import { acceleratorForSize, type Provider } from './session.js';
import { tileCount } from './tiles.js';

export interface UpscaleConfig {
  /** The bundled worker entry (`dist/workers/upscale-upscale.mjs`). */
  entry: string;
  node?: string;
  /** Where the worker's private folder is made: the data folder's `tmp`, not `/tmp`. */
  tempRoot?: string;
  /** Read-only paths the worker needs besides the model's folder: the natives' `node_modules`. */
  readPaths?: readonly string[];
  /** Where the pinned model should be; null when the build has none. */
  modelFile: string | null;
  modelSha256?: string;
  accelerator: Provider | null;
  threads: number;
  /** The worker's wall clock: the task's remaining time (the estimate's `taskLimits`). */
  deadlineMs: number;
  /** The worker's resident-memory cap (`upscaleMemoryBytes`). */
  memoryBytes: number;
  /** How long a cancelled worker may take to stop before it is killed (a tile runs to its end). */
  cancelGraceMs?: number;
}

/** Why the model cannot be used in this process, once a worker found out. */
const unusable = new Map<string, string>();

/** Null when the model file is there and has not been found unusable, else why it is not used. */
export function modelReason(config: Pick<UpscaleConfig, 'modelFile'>): string | null {
  if (config.modelFile === null || !existsSync(config.modelFile)) return REASONS.model_missing;
  return unusable.get(config.modelFile) ?? null;
}

/** Models whose absence has been logged (once each). */
const logged = new Set<string>();

/** Forget what the workers found (a new model file was built). */
export function resetModelState(): void {
  unusable.clear();
  logged.clear();
}

const MiB = 2 ** 20;
/**
 * The model's session and Node, measured with the x4 canvas taken out (macOS arm64, 2026-12-11): the CPU about 750 MiB
 * at 512 x 512; CoreML 1,883 MiB peak RSS for the 2 MP cap (most of it its compiled model). DirectML is not measured
 * here (its buffers live on the GPU).
 */
const SESSION_BYTES: Record<Provider, number> = {
  cpu: 768 * MiB,
  coreml: 2048 * MiB,
  dml: 1536 * MiB,
};

/**
 * The worker's memory cap for an upscale of a `width` x `height` input: the session (none for Lanczos), the source,
 * the x4 canvas, the resized output and the alpha's copy (sharp's buffers counted twice), plus Node itself.
 */
export function upscaleMemoryBytes(
  width: number,
  height: number,
  scale: number,
  channels: 3 | 4,
  provider: Provider | null,
): number {
  const px = width * height;
  const model = provider ? SESSION_BYTES[provider] : 0;
  const canvas = provider ? px * 16 * 3 : 0;
  const output = px * scale * scale * channels * 2;
  const alpha = channels === 4 ? px * scale * scale * 4 * 2 : 0;
  return 256 * MiB + model + px * channels + canvas + output + alpha;
}

export interface UpscaleCall {
  signal?: AbortSignal;
  /** `(done, total)` for each tile and once at the end; a `TaskCancelled` it throws stops the run. */
  onTile?: (done: number, total: number) => Promise<void> | void;
  log?: (message: string) => void;
}

export interface UpscaleOutcome {
  raster: Raster;
  /** The step's history parameters (`scale` is added by `composePipeline`). */
  params: Record<string, unknown>;
  /** This machine's measured seconds per tile, for the estimate (runs of 4 or more tiles only). */
  observedSecondsPerTile: number | null;
}

/** A retry with Lanczos needs at least this long: a worker starts in about 100 ms. */
const MIN_RETRY_MS = 1000;

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** What the host asked a worker for: the model, or Lanczos for a reason it decided. */
type Asked = { model: true } | { model: false; code: ReasonCode; reason: string };

const MODEL_REASONS: readonly string[] = [
  REASONS.model_missing,
  REASONS.model_mismatch,
  REASONS.model_unloadable,
];

/** What a provider may be, given the accelerator that was asked for: `null` means the CPU only. */
function providerFits(provider: unknown, accelerator: Provider | null): provider is Provider {
  return provider === 'cpu' || (accelerator !== null && provider === accelerator);
}

/** The reason a CPU ran in place of an accelerator: a text this package writes, for the accelerator that was asked. */
const FALLBACK = /^(coreml|dml) (did not open the model|failed on a tile): /;

/**
 * The fallback reason from a worker, cleaned (control characters out, at most 200 characters) and required to be of
 * the form the session writes and to name the accelerator that was asked for; else null.
 */
function cleanFallback(value: unknown, accelerator: Provider | null): string | null {
  if (typeof value !== 'string' || value.length > 2000) return null;
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, '').slice(0, 200);
  const match = FALLBACK.exec(text);
  return match && match[1] === accelerator ? text : null;
}

/**
 * A worker's answer is an untrusted blob: every field the host uses is checked against what it asked for, and the
 * free text in it must be one of the texts this package writes (it reaches the history and the user). The tile count
 * is the grid's, and the provider is the accelerator asked for or the CPU, with the reason when it is the CPU.
 */
function checkReply(
  value: unknown,
  expected: { width: number; height: number; channels: number; tiles: number },
  asked: Asked,
  accelerator: Provider | null,
): UpscaleReply {
  const r = value as Record<string, unknown>;
  const bad = () => new StepError('The upscale worker gave an invalid answer.');
  if (typeof r !== 'object' || r === null) throw bad();
  if (
    r['width'] !== expected.width ||
    r['height'] !== expected.height ||
    r['channels'] !== expected.channels
  ) {
    throw bad();
  }
  if (r['backend'] === 'lanczos') {
    if (asked.model) {
      const missing =
        r['reason_code'] === 'model_missing' && MODEL_REASONS.includes(r['reason'] as string);
      const failed = r['reason_code'] === 'model_failed' && r['reason'] === REASONS.model_failed;
      if (!missing && !failed) throw bad();
      // only "the model cannot be used at all" may mark it so for this process
      if (r['model_unusable'] !== undefined && (r['model_unusable'] !== true || !missing))
        throw bad();
    } else if (
      r['reason_code'] !== asked.code ||
      r['reason'] !== asked.reason ||
      r['model_unusable'] !== undefined
    ) {
      throw bad();
    }
  } else if (r['backend'] === 'realesrgan' && asked.model) {
    if (r['tiles'] !== expected.tiles) throw bad();
    if (!providerFits(r['provider'], accelerator)) throw bad();
    const spt = r['seconds_per_tile'];
    if (spt !== null && spt !== undefined && !(typeof spt === 'number' && spt >= 0 && spt < 3600))
      throw bad();
    // a CPU that ran although an accelerator was asked for says why, and nothing else may carry a reason
    const cpuInstead = accelerator !== null && r['provider'] === 'cpu';
    if (cpuInstead || r['provider_fallback'] !== undefined) {
      const text = cleanFallback(r['provider_fallback'], accelerator);
      if (!cpuInstead || text === null) throw bad();
      r['provider_fallback'] = text;
    }
  } else {
    throw bad();
  }
  return r as unknown as UpscaleReply;
}

/**
 * Upscale `raster` (8-bit RGB or RGBA) by `scale`. Throws `StepError` for a scale the step does not have or an output
 * beyond the limits (before any work), `TaskCancelled` after a cancel, and the worker's `ProcError` for its deadline,
 * budget or memory cap (the image fails; there is no Lanczos for time).
 */
export async function runUpscale(
  raster: Raster,
  scale: number,
  config: UpscaleConfig,
  call: UpscaleCall = {},
): Promise<UpscaleOutcome> {
  if (!SUPPORTED_SCALES.includes(scale)) {
    throw new StepError(
      `Unsupported scale factor ${scale}. Supported: [${SUPPORTED_SCALES.join(', ')}]`,
    );
  }
  if (raster.depth !== 8 || (raster.channels !== 3 && raster.channels !== 4)) {
    throw new StepError('The upscale takes an 8-bit RGB or RGBA image.');
  }
  const { width, height } = raster;
  const channels = raster.channels;
  checkUpscaleLimits(width, height, scale);
  const reason = modelReason(config);
  const plan = planUpscale(width, height, reason);
  if (
    reason !== null &&
    plan.reason_code === 'model_missing' &&
    !logged.has(config.modelFile ?? '')
  ) {
    logged.add(config.modelFile ?? '');
    call.log?.(`Real-ESRGAN model not available (${reason}); upscale uses Lanczos`);
  }
  const expected = { width: width * scale, height: height * scale, channels };
  const accelerator = acceleratorForSize(config.accelerator, width, height);

  const once = async (
    deadlineMs: number,
    backend: 'model' | 'lanczos',
    code?: ReasonCode,
    reason?: string,
  ) => {
    const folder = makeSafeWorkDir(config.tempRoot);
    const controller = new AbortController();
    const abort = () => controller.abort();
    call.signal?.addEventListener('abort', abort, { once: true });
    if (call.signal?.aborted) controller.abort();
    let cancelled: unknown = null;
    let chain: Promise<void> = Promise.resolve();
    try {
      const data = raster.data as Uint8Array;
      writeFileSync(path.join(folder, 'input.raw'), data.subarray(0, width * height * channels));
      const model = backend === 'model' ? realPath(config.modelFile!) : null;
      const request: UpscaleRequest = {
        op: 'upscale',
        folder,
        input: 'input.raw',
        output: 'output.raw',
        width,
        height,
        channels,
        scale: scale as 2 | 3 | 4,
        model: model ? { file: model, sha256: config.modelSha256 ?? MODEL_SHA256 } : null,
        ...(model ? {} : { reason_code: code, reason }),
        accelerator,
        threads: config.threads,
      };
      const reply = await runWorker<unknown>({
        entry: config.entry,
        node: config.node,
        profile: 'upscale',
        folder,
        readPaths: [...(config.readPaths ?? []), ...(model ? [path.dirname(model)] : [])],
        payload: request,
        deadlineMs,
        memoryBytes: config.memoryBytes,
        signal: controller.signal,
        cancelGraceMs: config.cancelGraceMs,
        onProgress: (value) => {
          const v = value as { done?: unknown; total?: unknown };
          if (!call.onTile || typeof v !== 'object' || v === null) return;
          const { done, total } = v;
          if (!isInt(done) || !isInt(total) || done < 0 || total < 1 || done > total) return;
          chain = chain.then(async () => {
            if (cancelled) return;
            try {
              await call.onTile!(done, total);
            } catch (error) {
              cancelled = error;
              controller.abort();
            }
          });
        },
      });
      await chain;
      if (cancelled) throw cancelled;
      const asked: Asked = model ? { model: true } : { model: false, code: code!, reason: reason! };
      const checked = checkReply(
        reply,
        { ...expected, tiles: tileCount(width, height) },
        asked,
        accelerator,
      );
      // A worker may write any size into its folder: the file must be a regular file of exactly the size, before a read
      const file = path.join(folder, 'output.raw');
      const info = lstatSync(file);
      if (!info.isFile() || info.size !== expected.width * expected.height * channels) {
        throw new StepError('The upscale worker gave an invalid answer.');
      }
      const bytes = readFileSync(file);
      // A cancel that came after the worker's answer still keeps nothing
      if (cancelled) throw cancelled;
      if (call.signal?.aborted) throw new TaskCancelled();
      return { reply: checked, data: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length) };
    } catch (error) {
      await chain;
      if (cancelled) throw cancelled;
      if (call.signal?.aborted) throw new TaskCancelled();
      throw error;
    } finally {
      call.signal?.removeEventListener('abort', abort);
      removeWorkDir(folder);
    }
  };

  let result;
  const started = awake.now();
  if (plan.backend === 'realesrgan') {
    try {
      result = await once(config.deadlineMs, 'model');
    } catch (error) {
      // Time, memory, a cancel, a refused answer and a protocol violation end the image; a failure of the model is
      // answered with Lanczos, inside what is left of the time (a crash after a long run gets no second deadline).
      const recoverable = error instanceof ProcError && ['failed', 'crashed'].includes(error.kind);
      const remaining = config.deadlineMs - (awake.now() - started);
      if (!recoverable || remaining < MIN_RETRY_MS) throw error;
      call.log?.(
        `Real-ESRGAN inference failed (${(error as ProcError).kind}); upscale uses Lanczos`,
      );
      result = await once(remaining, 'lanczos', 'model_failed', REASONS.model_failed);
    }
  } else {
    result = await once(config.deadlineMs, 'lanczos', plan.reason_code!, plan.reason!);
  }

  const { reply, data } = result;
  if (reply.backend === 'lanczos' && reply.model_unusable && config.modelFile) {
    unusable.set(config.modelFile, reply.reason!);
    logged.add(config.modelFile);
    call.log?.(`Real-ESRGAN model not used: ${reply.reason}; upscale uses Lanczos`);
  }
  const params: Record<string, unknown> =
    reply.backend === 'lanczos'
      ? { backend: 'lanczos', reason_code: reply.reason_code, reason: reply.reason }
      : {
          backend: 'realesrgan',
          tiles: reply.tiles,
          provider: reply.provider,
          ...(reply.provider_fallback ? { provider_fallback: reply.provider_fallback } : {}),
        };
  const observed =
    reply.backend === 'realesrgan' &&
    (reply.tiles ?? 0) >= 4 &&
    typeof reply.seconds_per_tile === 'number'
      ? reply.seconds_per_tile
      : null;
  return {
    raster: { ...raster, width: expected.width, height: expected.height, data },
    params,
    observedSecondsPerTile: observed,
  };
}

/**
 * Measure this machine's seconds per tile (`calibrate_upscale`): `skipped` with the reason when the model cannot be
 * used. The caller stores a success with `recordObserved` (the tasks package registers this on the pipeline queue).
 */
export async function calibrate(
  config: UpscaleConfig,
  signal?: AbortSignal,
): Promise<CalibrateReply> {
  const reason = modelReason(config);
  if (reason !== null) return { status: 'skipped', reason };
  // The real path: the worker's grant is the real one, and a read by a linked path (macOS's /var) is refused.
  const model = realPath(config.modelFile!);
  const folder = makeSafeWorkDir(config.tempRoot);
  try {
    const reply = (await runWorker<unknown>({
      entry: config.entry,
      node: config.node,
      profile: 'upscale',
      folder,
      readPaths: [...(config.readPaths ?? []), path.dirname(model)],
      payload: {
        op: 'calibrate',
        model: { file: model, sha256: config.modelSha256 ?? MODEL_SHA256 },
        accelerator: config.accelerator,
        threads: config.threads,
      },
      deadlineMs: config.deadlineMs,
      memoryBytes: config.memoryBytes,
      signal,
    })) as Record<string, unknown>;
    if (reply?.['status'] === 'skipped') {
      const why = reply['reason'];
      if (typeof why !== 'string' || !MODEL_REASONS.includes(why)) {
        throw new StepError('The upscale worker gave an invalid answer.');
      }
      unusable.set(config.modelFile!, why);
      return { status: 'skipped', reason: why };
    }
    const spt = reply?.['seconds_per_tile'];
    const provider = reply?.['provider'];
    if (
      reply?.['status'] !== 'success' ||
      !(typeof spt === 'number' && spt > 0 && spt < 3600) ||
      !providerFits(provider, config.accelerator)
    ) {
      throw new StepError('The upscale worker gave an invalid answer.');
    }
    return { status: 'success', seconds_per_tile: spt, provider: provider as Provider };
  } finally {
    removeWorkDir(folder);
  }
}
