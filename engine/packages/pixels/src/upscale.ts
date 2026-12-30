// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The resampling half of the upscale step and its limit check. The model
// (Real-ESRGAN on ONNX Runtime) belongs to `upscale`, which the host runs between the two halves of a job; this is what runs when the
// model is missing, fails or the input is too large, and the history says why. libvips's enlargement is not Lanczos:
// the step's history row still names the backend `lanczos`.
import type { Raster } from './types.js';
import { StepError } from './types.js';
import { checkOutputSize } from './limits.js';
import { kernelFor, resample } from './resize.js';

export const SUPPORTED_SCALES: readonly number[] = [2, 3, 4];

/** Refuse an upscale whose output would exceed the upload limits, before any inference. */
export function checkUpscaleLimits(width: number, height: number, scale: number): void {
  checkOutputSize(width * scale, height * scale, `Upscale x${scale} of a ${width}x${height} image`);
}

/** `scale` times the size, resampled (Lanczos kernel); an alpha channel is resampled with it. */
export async function upscaleResample(r: Raster, scale: number): Promise<Raster> {
  if (!SUPPORTED_SCALES.includes(scale)) {
    throw new StepError(
      `Unsupported scale factor ${scale}. Supported: [${SUPPORTED_SCALES.join(', ')}]`,
    );
  }
  checkUpscaleLimits(r.width, r.height, scale);
  return resample(r, r.width * scale, r.height * scale, kernelFor('lanczos'));
}
