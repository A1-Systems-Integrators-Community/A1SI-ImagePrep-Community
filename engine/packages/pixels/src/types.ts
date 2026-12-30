// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The pixels package's types. `Raster` and `Step` are the contract's; the pipeline works on 8-bit
// RGB or RGBA rasters (channels 3 or 4), in the job's working colour space, and every function returns a new one.
import type { ColourSpace, Raster, StepContext } from '@imageprep/contract';

export type { ColourSpace, Raster, StepContext };

/** An options snapshot: the ProcessingPreset field names. Unset options are `null` or missing (use `opt`). */
export type Options = Record<string, unknown>;

/** What a step records in its history row's parameters. */
export type StepParams = Record<string, unknown>;

/** The job's working colour spaces (the names as stored in `color_profile`). */
export type SpaceName = 'srgb' | 'display_p3' | 'adobe_rgb';

/** A box `[left, top, right, bottom]` in pixels. */
export type Box = readonly [number, number, number, number];

/** A seeded random source (see `rng.ts`). */
export interface Rng {
  /** Uniform in [0, 1). */
  next(): number;
  /** Normal with mean 0 and standard deviation `sigma`. */
  normal(sigma: number): number;
  /** Uniform integer in [lo, hi]. */
  int(lo: number, hi: number): number;
}

/** A change to the encoded file's bytes. */
export type OutputEdit = (encoded: Uint8Array) => Uint8Array;

/**
 * The per-image pipeline state (the context). The task fills `seedKey`, `organizationId`, `rng` and
 * `originalImage`; steps write `stepParams` and the output fields.
 */
export interface PipelineContext extends StepContext {
  seedKey: string;
  organizationId: string;
  /** The task has turned the source upright already (`auto_orient` then does nothing). */
  sourceUpright: boolean;
  /** The source's EXIF orientation (1 to 8), for `auto_orient` used on its own (outside a job). */
  sourceOrientation?: number;
  rng: Rng;
  /** What the running step writes for its history row. */
  stepParams?: StepParams;
  dpi?: number;
  /** The output as JPEG bytes, when a step made them, and what its history row says of it. */
  encodedJpeg?: { bytes: Uint8Array; params: StepParams };
  /** A step's last change to the encoded output. */
  outputEdit?: (raster: Raster, format: string) => Promise<OutputEdit | null>;
  qualityUsed?: number;
  /** The decoded original, for `quality_validation`. */
  originalImage?: Raster;
  qualityMetrics?: Record<string, unknown>;
  /** The task's start, ms since the epoch (the upscale model's time budget counts from it). */
  taskStartedMs?: number;
}

export interface Encoded {
  bytes: Uint8Array;
  contentType: string;
}

export type StepResult = Raster | Encoded;

export interface PipelineStep {
  /** Stored as `ProcessingHistory.operation`. */
  name: string;
  /** Groups the log. */
  category: string;
  /** The step keeps an alpha channel itself; any other one runs on RGB with the alpha set aside. */
  keepsAlpha?: boolean;
  run(raster: Raster, ctx: PipelineContext): Promise<StepResult>;
}

/** Steps a module adds (`composePipeline` has their place), from the same options. */
export interface PipelinePlan {
  steps(options: Options): PipelineStep[];
  /** The most memory one of them holds, in bytes per pixel on top of the image; 0 when none runs. */
  bytesPerPixel?(options: Options): number;
}

/** Read an option, using `fallback` when it is missing or null (inline snapshots store null for unset options). */
export function opt<T>(config: Options, key: string, fallback: T): T {
  const value = config[key];
  return value === null || value === undefined ? fallback : (value as T);
}

export class StepError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StepError';
  }
}

/** A safety refusal (the upload limits): `code` is part of the API contract. */
export class ImageSafetyError extends StepError {
  readonly code: string;
  constructor(message: string, code = 'image_safety_error') {
    super(message);
    this.name = 'ImageSafetyError';
    this.code = code;
  }
}
