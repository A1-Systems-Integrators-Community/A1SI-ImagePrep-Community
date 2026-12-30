// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// @imageprep/scoring: the package's only public surface.
//
// - the AI-detection score (`computeHeuristicScore`) and its task bodies (`scoreImage`, `scoreBatch`);
// - quality validation (`validateQuality`);
// - deconvolution sharpening;
// - the numerics `cv` stands on too: the FFT kit, the OpenCV and scikit-image calls.

export {
  sharpCodec,
  type Codec,
  type DecodedImage,
  type ImageFormat,
  type PixelImage,
} from './codec.js';
export {
  ENGINE_NAME,
  SCORING_TESTS,
  computeHeuristicScore,
  type ScoreOptions,
  type ScoreResult,
  type TestResult,
} from './score.js';
export { summarizeExif, type ExifSummarizer, type ExifSummary } from './exif-tags.js';
export {
  SCORE_BATCH_TASK,
  SCORE_IMAGE_TASK,
  scoreBatch,
  scoreImage,
  type BatchScoreDeps,
  type ScoreBatchResult,
  type ScoreCompute,
  type ScoreDeps,
  type ScoreImageResult,
  type ScoreStore,
} from './task.js';
export {
  validateQuality,
  computeSsim,
  computePsnr,
  estimateNoiseLevel,
  checkLowContrast,
  type QualityMetrics,
  type Rgb8,
} from './quality.js';
export { assertImage8, type Image8 } from './image8.js';
export { Fft, fft1d, fft2Float64, fft2Planes } from './fft.js';
// The OpenCV ports `cv` builds on: one copy of each
export {
  canny,
  gaussianKernel,
  gaussianKsize,
  grayCv,
  separableBlur,
  type FloatPlane,
  type Plane,
} from './filters.js';
export { clahe } from './color.js';
export { percentile, polyfitLine, reflect, reflect101, std } from './numeric.js';
export {
  DECONV_TILE,
  deconvolutionSharpen,
  deconvolutionStep,
  gaussianPsf1d,
  registerScoringSteps,
  type DeconvolutionOptions,
} from './deconvolution.js';
