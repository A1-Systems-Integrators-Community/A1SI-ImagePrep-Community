// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// @imageprep/tasks: the package's only public surface. The task bodies registered with `jobs` and the `pipeline`
// worker's operations. The worker (staged input, scoring in a worker), the scoring tasks, `process_batch`,
// `process_single_image`, thumbnails, the purges and the import's parse.
export {
  INPUT_NAME,
  MAX_OUTPUT_BYTES,
  MAX_WAITING_SCORES,
  outputCapBytes,
  OUTPUT_NAME,
  processAnswer,
  processInWorker,
  scoreAnswer,
  scoreInWorker,
  setWorkerFontPath,
  workerScoring,
  type ProcessAnswer,
  type ProcessRequest,
  type ScoreAnswer,
} from './worker-calls.js';
export {
  uploadAnswer,
  UPLOAD_PARSE_MEMORY,
  UPLOAD_PARSE_HEADROOM,
  UPLOAD_PARSE_MS,
  workerProbe,
  type UploadProbeOptions,
} from './upload-probe.js';
export {
  UPLOAD_NAME,
  uploadParseHandler,
  uploadParseOps,
  type UploadAnswer,
} from './upload-parse.js';
export type {
  Decoded,
  DecodeRow,
  DecodeRun,
  FinishInput,
  ImagePart,
  PipelineModule,
  PrepareInput,
  SkipInput,
  SourceKind,
  WorkingSpace,
} from './modules.js';
export { batchScoreDeps, registerScoringTasks, scoreStore } from './score-tasks.js';
export {
  NOT_DECODED,
  ORIGINAL_FILE,
  RASTER_FILE,
  pipelineHandler,
  stagedPath,
  type ProcessPayload,
  SCORE_APART_PIXELS,
  STEPS_DIFFER,
} from './pipeline-worker.js';
export { registerWorkerSteps } from './worker-steps.js';
export {
  BATCH_COMPLETE_TASK,
  FAILURE_MESSAGES,
  PROCESS_BATCH_TASK,
  PROCESS_SINGLE_TASK,
  cleanMessage,
  createImageRun,
  imageTaskLimits,
  SOFT_SECONDS_PER_MEGAPIXEL,
  refuseOptions,
  type ImageResult,
  type ImageRun,
  type ImageRunDeps,
} from './image-run.js';
export {
  PURGE_ORG_TASK,
  PURGE_TASK,
  THUMBNAILS_TASK,
  registerLibraryTasks,
  type LibraryTaskDeps,
} from './library-tasks.js';
export {
  CALIBRATE_UPSCALE_TASK,
  createUpscaleSupport,
  type EstimatePort,
  type UpscaleSupport,
  type UpscaleSupportOptions,
} from './upscale-tasks.js';
