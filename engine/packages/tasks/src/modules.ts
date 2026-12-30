// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What the pipeline's tasks and the `pipeline` worker ask of a module (`modules` has the rule: a module is
// compiled in, never loaded). The tasks never import a module: the sidecar composes the ones it was built with and hands
// these parts in.
import type { FileKind, ImageRow } from '@imageprep/library-api';
import type {
  Options,
  PipelineContext,
  PipelinePlan,
  PipelineStep,
  Raster,
} from '@imageprep/pixels';

/** The colour spaces a job works in (`color_profile`). */
export type WorkingSpace = 'srgb' | 'display_p3' | 'adobe_rgb';

/** What the task gives a module that decodes a file. */
export interface DecodeRun {
  options: Options;
  /** The colour space the pixels are to be in. */
  space: WorkingSpace;
  /** The data folder's temp root (`workerTempRoot`): where the module's child makes its folder. */
  tempRoot: string;
  signal: AbortSignal;
  /** The largest file the child stages (`FileKind.maxFileSize`). */
  maxFileBytes: number;
  /** A quick look is enough, for a thumbnail: the `first`, or `again` when the worker could not finish that. */
  quick?: 'first' | 'again';
}

/** What a module decoded in its child; its worker half makes the raster of it (`PipelineModule.finish`). */
export interface Decoded {
  data: Uint8Array;
  /** The module's own description of `data`. */
  info: Record<string, unknown>;
  /** The picture's size, and its EXIF in the shape `Image.exif_data` stores, for a row that has none. */
  size?: [number, number];
  exifData?: Record<string, unknown> | null;
}

/** A file type the pipeline worker has no decoder for: the module reads it, in a child of its own that the host starts. */
export interface SourceKind extends FileKind {
  /** True for an error this module wrote for the user (a refusal or a failure): its text may be shown. */
  isRefusal(error: unknown): boolean;
  decode(file: string, run: DecodeRun): Promise<Decoded>;
}

/** A module's part in the image tasks, in the host's process. */
export interface ImagePart {
  /** Its `PipelineModule`'s id. */
  readonly id: string;
  /** The steps it adds; the worker's half has the same plan. */
  readonly plan?: PipelinePlan;
  readonly source?: SourceKind;
  /**
   * What its worker half is handed for a picture, as JSON (`PrepareInput.handed`). **No secret**: a worker reads files from
   * outside. A `StepError` it throws is the picture's failure.
   */
  handOver?(options: Options, image: ImageRow): unknown;
}

/** What the worker's `finish` hook is given: what the host's half decoded, as the worker staged it. */
export interface FinishInput extends Pick<Decoded, 'data' | 'info'> {
  space: WorkingSpace;
  /** The job's pixel and side limits (`getLimits()`), which the raster must keep. */
  limits: { maxPixels: number; maxDimension: number };
}

/**
 * The worker side of a module: what the `pipeline` worker (a process of its own) calls. The worker composes the modules
 * (`registerSteps` once per process, `prepare` per image, and so on). Every hook is optional.
 */
export interface PipelineModule {
  readonly id: string;
  readonly plan?: PipelinePlan;
  /** Once per worker process: registers step bodies (`pixels`' `registerStep`). */
  registerSteps?(options: { pipelineWorkers?: number }): void;
  /**
   * Once per image, after its `PipelineContext` is made and before a step runs: sets up the module's per-image state. It
   * throws a `StepError` to fail the image with a message the person may read.
   */
  prepare?(input: PrepareInput): void;
  /** The names of its own steps to leave out for this picture. Called for a full run or a `head`, never for a `tail` (which is
   *  told what was skipped). */
  skipSteps?(input: SkipInput): Promise<string[]>;
  /** The upright raster of an original the module's host half decoded, and its history row in a job. */
  finish?(input: FinishInput): Promise<{ raster: Raster; row?: DecodeRow }>;
}

/** The history row of an original a module decoded. */
export interface DecodeRow {
  operation: string;
  parameters: Record<string, unknown>;
}

/** What `PipelineModule.prepare` is given. */
export interface PrepareInput {
  context: PipelineContext;
  /** The job's options (`options_snapshot`). */
  options: Options;
  organizationId: string;
  /** What `ImagePart.handOver` returned. */
  handed: unknown;
}

/** What `PipelineModule.skipSteps` is given. */
export interface SkipInput {
  raster: Raster;
  /** The whole composed pipeline, in order. */
  steps: readonly PipelineStep[];
  options: Options;
  signal: AbortSignal;
  log: (line: string) => void;
}
