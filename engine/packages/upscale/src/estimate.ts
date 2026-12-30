// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// How long an upscale takes on this machine, and the time limits of the task that runs it.
//
// The model works in 128 px tiles, each costing about the same, so the time is the tile count times the seconds per
// tile. That figure is measured on this machine (`calibrate`, the first time an estimate is asked for) and kept in
// `<data folder>/upscale-calibration.json` with the setting it was measured under: the CPU count, the inference
// threads per worker, the pipeline workers and the provider (CoreML and DirectML differ from the CPU by a factor).
// When any of them changes the figure is dropped and measured again. Every real upscale of 4 or more tiles folds its
// own figure in. Until a measurement exists the estimate says so (`calibrated` false) and uses a default.
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SUPPORTED_SCALES, StepError, checkUpscaleLimits } from '@imageprep/pixels';
import type { Provider } from './session.js';
import { TILE, tileCount } from './tiles.js';

export { TILE };
export const FILE_NAME = 'upscale-calibration.json';
/** Seconds a tile with no measurement: a machine with 8 or more cores, fewer (the defaults). */
export const DEFAULT_SECONDS_PER_TILE: readonly [number, number] = [3.0, 10.0];
/** The range shown around the figure: tiles at the edge are cheaper, a busy machine slower. */
export const LOW_FACTOR = 0.6;
export const HIGH_FACTOR = 1.6;
/** A task's soft limit is this many times the longest upscale it may run, plus a margin, up to a cap (hard: +30 s). */
export const LIMIT_FACTOR = 3;
export const LIMIT_MARGIN_S = 120;
export const LIMIT_CAP_S = 4 * 3600;
/** Tiles timed by a calibration, after one warm-up. */
export const EXPERIMENT_TILES = 2;
/** Largest input (pixels) sent to the model: 2 MP, at most 144 tiles; larger inputs use Lanczos, and say so. */
export const MODEL_MAX_INPUT_PIXELS = 2_000_000;
/** Threads past 4 buy about 10% (measured with ONNX Runtime: a factor of 1.44). */
export const MAX_THREADS = 4;

/** The machine's figures an estimate depends on (a seam for tests). */
export interface Setting {
  cpus: number;
  threads: number;
  workers: number;
  provider: Provider;
}

/**
 * Inference threads for one worker (`torch_threads`): the cores less a quarter for the UI, shared by the pipeline
 * workers, at most 4; `override` (`IMAGEPREP_TORCH_THREADS`'s successor) wins when positive.
 */
export function inferenceThreads(cpus: number, workers: number, override = 0): number {
  if (Number.isInteger(override) && override > 0) return override;
  const w = Math.max(1, Math.trunc(workers) || 1);
  const c = Math.max(1, Math.trunc(cpus) || 1);
  const usable = c - Math.max(1, Math.floor(c / 4));
  return Math.max(1, Math.min(MAX_THREADS, Math.floor(usable / w)));
}

/** This machine's CPU count, as `os.cpu_count()`. */
export const cpuCount = (): number => os.availableParallelism?.() ?? os.cpus().length ?? 1;

export interface Calibration {
  seconds_per_tile: number;
  measured_at: number | null;
}

const sameSetting = (a: unknown, b: Setting): boolean =>
  typeof a === 'object' &&
  a !== null &&
  Object.keys(a).length === 4 &&
  (['cpus', 'threads', 'workers', 'provider'] as const).every(
    (k) => (a as Record<string, unknown>)[k] === b[k],
  );

/** The stored measurement when it was made under `setting`, else null (missing, unreadable, stale). */
export function loadCalibration(dataDir: string, setting: Setting): Calibration | null {
  try {
    const data = JSON.parse(readFileSync(path.join(dataDir, FILE_NAME), 'utf8')) as Record<
      string,
      unknown
    >;
    const seconds = Number(data['seconds_per_tile']);
    if (!sameSetting(data['setting'], setting) || !(seconds > 0 && seconds < 3600)) return null;
    const at = data['measured_at'];
    return { seconds_per_tile: seconds, measured_at: typeof at === 'number' ? at : null };
  } catch {
    return null;
  }
}

/** Keep a measurement atomically (a reader never sees half a file); a failed write is logged, not thrown. */
export function saveCalibration(
  dataDir: string,
  setting: Setting,
  secondsPerTile: number,
  log: (message: string) => void = () => undefined,
  now: () => number = Date.now,
): void {
  const file = path.join(dataDir, FILE_NAME);
  const temp = path.join(dataDir, `${FILE_NAME}.${process.pid}.tmp`);
  const body = {
    seconds_per_tile: secondsPerTile,
    setting,
    measured_at: Math.floor(now() / 1000),
  };
  try {
    writeFileSync(temp, JSON.stringify(body));
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    log(`Could not store the upscale calibration: ${(error as Error).name}`);
  }
}

/** Fold a real run's figure into the stored one (the mean of the two; the first run just stores it). */
export function recordObserved(
  dataDir: string,
  setting: Setting,
  secondsPerTile: number,
  log?: (message: string) => void,
): void {
  if (!(secondsPerTile > 0 && secondsPerTile < 3600)) return;
  const stored = loadCalibration(dataDir, setting);
  saveCalibration(
    dataDir,
    setting,
    stored === null ? secondsPerTile : (stored.seconds_per_tile + secondsPerTile) / 2,
    log,
  );
}

/** [the figure to use, the stored measurement or null when it is the default]. */
export function secondsPerTile(dataDir: string, setting: Setting): [number, Calibration | null] {
  const stored = loadCalibration(dataDir, setting);
  if (stored) return [stored.seconds_per_tile, stored];
  return [DEFAULT_SECONDS_PER_TILE[setting.cpus >= 8 ? 0 : 1], null];
}

export type Backend = 'realesrgan' | 'lanczos';
export type ReasonCode = 'model_missing' | 'input_too_large' | 'model_failed';

export interface Plan {
  backend: Backend;
  reason_code: ReasonCode | null;
  reason: string | null;
}

export const REASONS: Record<ReasonCode | 'model_mismatch' | 'model_unloadable', string> = {
  input_too_large: `the input is above ${MODEL_MAX_INPUT_PIXELS} px, the model's limit`,
  model_missing: 'the Real-ESRGAN weights are missing',
  model_mismatch: 'the Real-ESRGAN model file does not match its pinned SHA-256',
  model_unloadable: 'the Real-ESRGAN weights could not be loaded',
  model_failed: 'the model failed on this image',
};

/**
 * What an upscale of this input would use, without loading the model (`plan`): `modelReason` is null when the
 * model file is there and has not failed to load in this process, else why it is not usable.
 */
export function planUpscale(width: number, height: number, modelReason: string | null): Plan {
  if (width * height > MODEL_MAX_INPUT_PIXELS) {
    return { backend: 'lanczos', reason_code: 'input_too_large', reason: REASONS.input_too_large };
  }
  if (modelReason !== null)
    return { backend: 'lanczos', reason_code: 'model_missing', reason: modelReason };
  return { backend: 'realesrgan', reason_code: null, reason: null };
}

/** A square input of `MODEL_MAX_INPUT_PIXELS`, the largest the model takes. */
export function largestInput(): [number, number] {
  const side = Math.trunc(Math.sqrt(MODEL_MAX_INPUT_PIXELS));
  return [side, side];
}

export interface UpscaleEstimate extends Plan {
  is_estimate: true;
  input_width: number;
  input_height: number;
  scale: number;
  output_width: number;
  output_height: number;
  max_input_pixels: number;
  tiles: number;
  seconds: number;
  seconds_min: number;
  seconds_max: number;
  calibrated: boolean;
}

/**
 * What the upscale of a `width` x `height` input will do and take (`estimate`). Throws `StepError` for a scale the
 * step does not have or an output beyond the limits (the route's `unsupported_scale` and `output_too_large`).
 * The route adds `calibrating` (it queues `calibrate` when the figure is the default: jobs-api).
 */
export function estimateUpscale(
  width: number,
  height: number,
  scale: number,
  options: { dataDir: string; setting: Setting; modelReason: string | null },
): UpscaleEstimate {
  if (!SUPPORTED_SCALES.includes(scale)) {
    throw new StepError(
      `Unsupported scale factor ${scale}. Supported: [${SUPPORTED_SCALES.join(', ')}]`,
    );
  }
  checkUpscaleLimits(width, height, scale);
  const plan = planUpscale(width, height, options.modelReason);
  const base = {
    is_estimate: true as const,
    input_width: width,
    input_height: height,
    scale,
    output_width: width * scale,
    output_height: height * scale,
    ...plan,
    max_input_pixels: MODEL_MAX_INPUT_PIXELS,
  };
  if (plan.backend !== 'realesrgan') {
    return { ...base, tiles: 0, seconds: 1, seconds_min: 0, seconds_max: 2, calibrated: true };
  }
  const [perTile, stored] = secondsPerTile(options.dataDir, options.setting);
  const tiles = tileCount(width, height);
  const seconds = tiles * perTile;
  return {
    ...base,
    tiles,
    seconds: Math.ceil(seconds),
    seconds_min: Math.floor(seconds * LOW_FACTOR),
    seconds_max: Math.ceil(seconds * HIGH_FACTOR),
    calibrated: stored !== null,
  };
}

/** [soft, hard] seconds for a task of a job that upscales: room for the largest input the model takes. */
export function taskLimits(dataDir: string, setting: Setting): [number, number] {
  const [perTile] = secondsPerTile(dataDir, setting);
  const longest = tileCount(...largestInput()) * perTile;
  const soft = Math.min(LIMIT_CAP_S, Math.ceil(longest * LIMIT_FACTOR) + LIMIT_MARGIN_S);
  return [soft, soft + 30];
}
