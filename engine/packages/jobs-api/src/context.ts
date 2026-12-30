// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What every jobs-api route receives.
import type { FastifyInstance } from 'fastify';
import type { Deps } from '@imageprep/http';
import type { Jobs } from '@imageprep/jobs';
import type { LibraryContext, LibraryPart, UploadProbe } from '@imageprep/library-api';
import type { LibraryFiles } from '@imageprep/storage';
import type { OptionPart } from './option-parts.js';
import type { OptionRules } from './options.js';
import type { BoundPresetPort } from './preset-port.js';
import type { SystemPreset } from './seed.js';

/** `GET /jobs/estimate/`'s figures; the `upscale` package fills it. */
export interface UpscaleEstimatePort {
  /** The supported scales. */
  scales: readonly number[];
  /** The upscale estimate; throws `RangeError` with the refusal's message for `output_too_large`. */
  estimate(width: number, height: number, scale: number): Record<string, unknown>;
}

/** Routes a module adds: called once at registration with the same context the jobs API's own routes get. */
export type RoutesContribution = (app: FastifyInstance, ctx: JobsApiContext) => void;

export interface JobsApiOptions {
  /** The task queue (the sidecar's one `createJobs`): jobs are queued and cancelled through it. */
  jobs: Jobs;
  /** The library: the job's ZIP reads outputs through it. */
  files: LibraryFiles;
  /** The upload probe for the route context (the parse worker's); required, as library-api's. */
  probe: UploadProbe;
  estimate?: UpscaleEstimatePort;
  /** The `.imageprep` bundle's preset port: bound to this app's database when the routes are registered. */
  presetPort?: BoundPresetPort;
  /** Routes the modules add. */
  contributions?: readonly RoutesContribution[];
  /** What the modules add to the library (`LibraryApiOptions.parts`). */
  library?: readonly LibraryPart[];
  /** Processing options the modules add. */
  options?: readonly OptionPart[];
  /** Option sets the modules offer beside the engine's. */
  systemPresets?: readonly SystemPreset[];
  /** Seed the system presets when the routes are registered (at every start). Default true. */
  seed?: boolean;
}

export interface JobsApiContext {
  deps: Deps;
  jobs: Jobs;
  files: LibraryFiles;
  /** library-api's route context: the image JSON, signed links, download names. */
  library: LibraryContext;
  /** Every option, with its rules. */
  rules: OptionRules;
  estimate?: UpscaleEstimatePort;
}
