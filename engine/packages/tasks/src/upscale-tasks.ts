// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What `GET /jobs/estimate/` and `processing.calibrate_upscale` need from the `upscale` package:
// the estimate's figures for this machine, and the task that measures one tile's time. The model is not opened here:
// `estimateUpscale` only asks whether the file is there, and `calibrate` runs the worker.
import type { JobsApi } from '@imageprep/contract';
import { StepError } from '@imageprep/pixels';
import {
  TILE,
  TILE_PAD,
  acceleratorFor,
  calibrate,
  cpuCount,
  estimateUpscale,
  inferenceThreads,
  modelReason,
  recordObserved,
  taskLimits,
  upscaleMemoryBytes,
  type Setting,
  type UpscaleConfig,
} from '@imageprep/upscale';

/** `processing.calibrate_upscale`: 120 s soft, 150 s hard, on the pipeline queue. */
export const CALIBRATE_UPSCALE_TASK = {
  name: 'processing.calibrate_upscale',
  queue: 'pipeline',
  softTimeLimitSeconds: 120,
  timeLimitSeconds: 150,
  maintenance: true,
} as const;

export interface UpscaleSupportOptions {
  dataDir: string;
  /** Where the worker's private folders are made (`workerTempRoot`). */
  tempRoot: string;
  /** The bundled upscale worker (`dist/workers/upscale-upscale.mjs`), or null when this run has none. */
  entry: string | null;
  /** The natives' `node_modules`, the worker's read path. */
  nodeModules: string;
  /** The built model, or null when there is none (the estimate then says `model_missing`). */
  modelFile: string | null;
  /** The pipeline queue's slots: the inference threads are shared between them. */
  pipelineSlots: number;
  platform?: string;
  log?: (line: string) => void;
}

/** jobs-api's `UpscaleEstimatePort`, structurally (`tasks` does not depend on it). */
export interface EstimatePort {
  scales: readonly number[];
  estimate(width: number, height: number, scale: number): Record<string, unknown>;
}

export interface UpscaleSupport {
  estimate: EstimatePort;
  setting: Setting;
  config(): UpscaleConfig;
  /** Whether a job can run the step in a child (the bundled worker is there); else `pixels`' Lanczos runs in the worker. */
  available: boolean;
  /** [soft, hard] seconds for a task of a job that upscales (`taskLimits`). */
  limits(): [number, number];
  /** A real run's seconds per tile, for the next estimate. */
  observe(secondsPerTile: number): void;
  register(jobs: JobsApi): void;
}

export function createUpscaleSupport(options: UpscaleSupportOptions): UpscaleSupport {
  const accelerator = acceleratorFor(options.platform ?? process.platform);
  const cpus = cpuCount();
  const threads = inferenceThreads(cpus, options.pipelineSlots);
  const setting: Setting = {
    cpus,
    threads,
    workers: options.pipelineSlots,
    provider: accelerator ?? 'cpu',
  };
  const side = TILE + 2 * TILE_PAD;
  const config = (): UpscaleConfig => ({
    entry: options.entry ?? '',
    tempRoot: options.tempRoot,
    readPaths: [options.nodeModules],
    modelFile: options.modelFile,
    accelerator,
    threads,
    deadlineMs: CALIBRATE_UPSCALE_TASK.softTimeLimitSeconds * 1000,
    // one padded tile through the model: the session and a few buffers
    memoryBytes: upscaleMemoryBytes(side, side, 1, 3, accelerator ?? 'cpu'),
  });
  return {
    setting,
    config,
    available: options.entry !== null,
    limits: () => taskLimits(options.dataDir, setting),
    observe: (spt) => recordObserved(options.dataDir, setting, spt, options.log),
    estimate: {
      scales: [2, 3, 4],
      estimate(width, height, scale) {
        try {
          return {
            ...estimateUpscale(width, height, scale, {
              dataDir: options.dataDir,
              setting,
              modelReason: modelReason(config()),
            }),
          };
        } catch (error) {
          // the limits' refusal (`output_too_large`); the route has already refused a scale the step lacks
          if (error instanceof StepError) throw new RangeError(error.message, { cause: error });
          throw error;
        }
      },
    },
    register(jobs) {
      jobs.defineTask<[], unknown>(CALIBRATE_UPSCALE_TASK, async (_args, ctx) => {
        const reply = await calibrate(config(), ctx.signal);
        if (reply.status !== 'success') return { status: 'skipped', reason: reply.reason };
        recordObserved(options.dataDir, setting, reply.seconds_per_tile, options.log);
        return {
          status: 'success',
          seconds_per_tile: Math.round(reply.seconds_per_tile * 1000) / 1000,
        };
      });
    },
  };
}
