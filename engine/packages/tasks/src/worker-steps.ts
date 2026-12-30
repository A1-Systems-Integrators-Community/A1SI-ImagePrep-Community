// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The step bodies a `pipeline` worker registers with `pixels` (`registerStep`): the quality check, deconvolution and the
// `cv` steps. (A module registers its own: `PipelineModule.registerSteps`.) The upscale model is not
// here: a worker cannot start the `upscale` child, so a job that upscales is split around that step and the host runs
// it (`image-run.ts`).
import { registerEyeDetector, registerStep, splitAlpha, type Raster } from '@imageprep/pixels';
import { registerCvSteps } from '@imageprep/cv';
import { registerScoringSteps, validateQuality } from '@imageprep/scoring';

let registered = false;

/** The step bodies this worker knows. Once per process; `pipelineWorkers` is the count the NLM threads share cores with. */
export function registerWorkerSteps(options: { pipelineWorkers?: number } = {}): void {
  if (registered) return;
  registered = true;
  registerScoringSteps(registerStep as never);
  registerStep('quality_validation', async (raster, context, params) => {
    const original = context.originalImage;
    if (!original) return raster;
    const minSsim = Number(params['minSsim']);
    const minPsnr = Number(params['minPsnr']);
    const rgb = (r: Raster) => {
      const plain = r.channels === 4 ? splitAlpha(r).rgb : r;
      return {
        width: plain.width,
        height: plain.height,
        channels: 3 as const,
        data: plain.data as Uint8Array,
      };
    };
    context.qualityMetrics = { ...validateQuality(rgb(original), rgb(raster), minSsim, minPsnr) };
    return raster;
  });
  registerCvSteps(registerStep, registerEyeDetector, undefined, {
    ...(options.pipelineWorkers !== undefined ? { pipelineWorkers: options.pipelineWorkers } : {}),
  });
}
