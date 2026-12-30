// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// @imageprep/upscale: Real-ESRGAN x4plus on ONNX Runtime. The model is built from the pinned checkpoint
// (`model.ts`), runs in an `upscale` worker in 128 px tiles (`tiles.ts`, `handler.ts`) on CoreML, DirectML or the CPU
// (`session.ts`), with its progress, a cancel and an estimate (`progress.ts`, `estimate.ts`). `host.ts` is the step.
export {
  CHECKPOINT_BYTES,
  CHECKPOINT_SHA256,
  CHECKPOINT_URL,
  MODEL_BYTES,
  MODEL_FILE,
  MODEL_SHA256,
  ModelError,
  convertCheckpoint,
  downloadCheckpoint,
  ensureModel,
  isPinnedModel,
} from './model.js';
export { MODEL_SCALE, TILE, TILE_PAD, tileCount } from './tiles.js';
export { acceleratorFor, type Provider } from './session.js';
export {
  DEFAULT_SECONDS_PER_TILE,
  EXPERIMENT_TILES,
  FILE_NAME as CALIBRATION_FILE,
  MAX_THREADS,
  MODEL_MAX_INPUT_PIXELS,
  REASONS,
  cpuCount,
  estimateUpscale,
  inferenceThreads,
  largestInput,
  loadCalibration,
  planUpscale,
  recordObserved,
  secondsPerTile,
  taskLimits,
  type Plan,
  type Setting,
  type UpscaleEstimate,
} from './estimate.js';
export {
  ImageProgress,
  LABELS,
  TaskCancelled,
  UPSCALE_WEIGHT,
  WRITE_EVERY_MS,
  label,
  weights,
  type ProgressPorts,
} from './progress.js';
export {
  calibrate,
  modelReason,
  resetModelState,
  runUpscale,
  upscaleMemoryBytes,
  type UpscaleCall,
  type UpscaleConfig,
  type UpscaleOutcome,
} from './host.js';
