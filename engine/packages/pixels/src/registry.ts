// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What other packages plug into `compose_pipeline`: the steps they own (denoise and lens and scan in `cv`, the quality
// check and deconvolution in `scoring`) and the eye detector red-eye needs. Nobody registers `upscale`: the host runs the
// model (`tasks`).
// The pipeline names every step and its options; an owner registers the body under the same name. A step that is
// not registered fails the image with a clear message, never silently.
import type { Box, PipelineContext, Raster, StepParams } from './types.js';
import { StepError } from './types.js';

/** A step body: the raster in, the raster out; `params` are the step's options as the pipeline built them. */
export type StepImpl = (
  raster: Raster,
  ctx: PipelineContext,
  params: Record<string, unknown>,
) => Promise<Raster>;

const impls = new Map<string, StepImpl>();

export function registerStep(name: string, impl: StepImpl): void {
  impls.set(name, impl);
}

export function unregisterStep(name: string): void {
  impls.delete(name);
}

export function getStep(name: string): StepImpl | undefined {
  return impls.get(name);
}

/** Run the registered body of `name`, or fail the step. */
export async function runExternal(
  name: string,
  raster: Raster,
  ctx: PipelineContext,
  params: Record<string, unknown>,
): Promise<Raster> {
  const impl = impls.get(name);
  if (!impl) throw new StepError(`The processing step '${name}' is not available.`);
  return impl(raster, ctx, params);
}

/** Boxes `[x, y, w, h]` of eyes in full-image coordinates, the 20 largest first. */
export type EyeDetector = (rgb: Raster) => Promise<ReadonlyArray<Box>>;

let eyeDetector: EyeDetector | null = null;

export function registerEyeDetector(detector: EyeDetector | null): void {
  eyeDetector = detector;
}

export function getEyeDetector(): EyeDetector | null {
  return eyeDetector;
}

/** Steps that record history parameters beyond their options. */
export type { StepParams };
