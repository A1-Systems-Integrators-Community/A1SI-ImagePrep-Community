// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// @imageprep/cv: the package's only public surface. The OpenCV and scikit-image steps of the pipeline
// (denoise, lens, scan, deskew, dewarp) hand-ported over typed arrays, and YuNet faces and eyes on ONNX Runtime.
// `registerCvSteps(registerStep, registerEyeDetector, log, {pipelineWorkers})` gives `pixels`' pipeline their bodies; the
// `tasks` package calls it once per worker. Coverage of the OpenCV calls: docs/reference/engine-cv.md.
import type { EyeDetector, PipelineContext, Raster, StepImpl } from '@imageprep/pixels';
import { denoise } from './denoise.js';
import { setNlmPipelineWorkers } from './nlm.js';
import { strengthOf } from './planes.js';
import { deskew } from './deskew.js';
import { detectEyes, faceAwareCrop } from './faces.js';
import {
  correctDistortion,
  correctVignette,
  dehaze,
  removeChromaticAberration,
  removePurpleFringe,
} from './lens.js';
import {
  autoTrim,
  binarize,
  contentDewarp,
  descreen,
  despeckle,
  dustScratchRemoval,
  invertNegative,
  moireRemoval,
  removeColorCast,
  restoreFaded,
} from './scan.js';

export { strengthOf } from './planes.js';
export * from './denoise.js';
export * from './deskew.js';
export * from './faces.js';
export * from './lens.js';
export * from './scan.js';
export {
  bilateral8,
  bilateralFloat,
  gaussianBlur8,
  gaussianKernelFixed,
  gaussianMean8,
  replicate,
} from './blur.js';
export { CvRng, houghLinesP, type HoughOptions } from './hough.js';
export { medianBlur } from './median.js';
export { crossFilter, dilateSquare, openCross, rectFilter } from './morph.js';
export {
  MAX_NLM_THREADS,
  fastNlMeans,
  fastNlMeansColored,
  fastNlMeansThreaded,
  liveNlmThreads,
  nlmStripe,
  nlmThreads,
  nlmWeights,
  prepareNlm,
  setNlmPipelineWorkers,
  setNlmThreads,
  stripeRows,
  type ThreadFactory,
  type NlmOptions,
} from './nlm.js';
export {
  fixed32,
  remapImage,
  sampleLanczos4,
  sampleLinear,
  sampleLinearFloat,
  undistort,
  type RemapBorder,
} from './remap.js';
export { denoiseTvPlane, denoiseWaveletPlane, haarMaxLevel } from './restoration.js';
export { adaptiveGaussian, otsuLevel, sauvola, thresholdOtsu } from './threshold.js';

const strength = (p: Record<string, unknown>): number => strengthOf(num(p['strength'], 50));

const num = (v: unknown, fallback: number): number => {
  const n = v === null || v === undefined || v === '' ? fallback : Number(v);
  return Number.isFinite(n) ? n : fallback;
};

type Body = (
  r: Raster,
  ctx: PipelineContext,
  p: Record<string, unknown>,
) => Raster | Promise<Raster>;

/** The step bodies by the names `composePipeline` gives them. */
export const CV_STEPS: Readonly<Record<string, Body>> = {
  denoise: (r, ctx, p) => denoise(r, p['method'], strength(p), ctx.signal),
  dehaze: (r, ctx, p) => dehaze(r, strength(p), ctx.signal),
  lens_ca_removal: (r, ctx, p) => removeChromaticAberration(r, strength(p), ctx.signal),
  lens_vignette_correction: (r, _ctx, p) => correctVignette(r, strength(p)),
  lens_distortion_correction: (r, _ctx, p) =>
    correctDistortion(r, num(p['k1'], 0), num(p['k2'], 0)),
  purple_fringe_removal: (r, _ctx, p) => removePurpleFringe(r, strength(p)),
  despeckle: (r, _ctx, p) => despeckle(r, strength(p)),
  dust_scratch_removal: (r, _ctx, p) =>
    dustScratchRemoval(r, num(p['radius'], 3), num(p['threshold'], 20)),
  moire_removal: (r, ctx, p) => moireRemoval(r, strength(p), ctx.signal),
  descreen: (r, _ctx, p) => descreen(r, strength(p)),
  auto_trim: (r, _ctx, p) => autoTrim(r, num(p['fuzz'], 10)),
  remove_color_cast: (r, _ctx, p) => removeColorCast(r, p['target']),
  restore_faded: (r, _ctx, p) => restoreFaded(r, strength(p)),
  binarize: (r, ctx, p) => binarize(r, p['method'], num(p['blockSize'], 11), ctx.signal),
  invert_negative: (r) => invertNegative(r),
  content_dewarp: (r, ctx, p) => contentDewarp(r, strength(p), ctx.signal),
  deskew: (r, ctx) => deskew(r, ctx.signal),
  face_aware_crop: (r, ctx, p) =>
    faceAwareCrop(r, num(p['targetWidth'], 400), num(p['targetHeight'], 400), (m) => ctx.log(m)),
};

/**
 * Register this package's bodies with the pixels pipeline: `registerCvSteps(registerStep, registerEyeDetector)` from
 * `pixels`. The eye detector logs through `log` (the model's absence, once).
 */
export function registerCvSteps(
  registerStep: (name: string, impl: StepImpl) => void,
  registerEyeDetector?: (detector: EyeDetector | null) => void,
  log?: (message: string) => void,
  options: { pipelineWorkers?: number } = {},
): void {
  // the host passes a worker no environment: the count of pipeline workers sharing the cores comes in the request
  if (options.pipelineWorkers !== undefined) setNlmPipelineWorkers(options.pipelineWorkers);
  for (const [name, body] of Object.entries(CV_STEPS)) {
    registerStep(name, async (r, ctx, p) => body(r, ctx, p));
  }
  registerEyeDetector?.((rgb) => detectEyes(rgb, log));
}
