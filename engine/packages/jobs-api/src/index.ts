// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// @imageprep/jobs-api: the package's only public surface. Batches, presets, jobs, platform presets and the system
// presets' seeding.
import type { RouteModule } from '@imageprep/http';
import { routeContext } from '@imageprep/library-api';
import type { JobsApiContext, JobsApiOptions } from './context.js';
import { createOptionRules } from './options.js';
import { registerBatches } from './routes/batches.js';
import { registerJobCreate } from './routes/jobs-create.js';
import { registerJobs } from './routes/jobs.js';
import { registerPlatformPresets } from './routes/platform-presets.js';
import { registerPresets } from './routes/presets.js';
import { seedPresets } from './seed.js';

export type {
  JobsApiContext,
  JobsApiOptions,
  RoutesContribution,
  UpscaleEstimatePort,
} from './context.js';
// What a module's routes and options build on: the form-field validator the option bodies use.
export { bound, invalid, runFields, type FieldSpec } from './options-fields.js';
export type { OptionField, OptionPart, OptionValues } from './option-parts.js';
export { batchRunJson, jobJson, jobNames, progressPercent, type JobRow } from './job-json.js';
export { SYSTEM_PRESETS, seedPresets, type SystemPreset } from './seed.js';
export { createPresetPort, type BoundPresetPort } from './preset-port.js';
export {
  NOT_EXPOSED,
  OPTION_DEFAULTS,
  OPTION_FIELDS,
  OPTION_RANGES,
  OUTPUT_FORMATS,
  createOptionRules,
  type JobCreate,
  type OptionRules,
} from './options.js';

/** The routes of batches, presets, platform presets and jobs. Registering them seeds the system presets. */
export function jobsRoutes(options: JobsApiOptions): RouteModule {
  return async (app, deps) => {
    const rules = createOptionRules(options.options);
    const ctx: JobsApiContext = {
      deps,
      jobs: options.jobs,
      files: options.files,
      library: routeContext(app, deps, {
        files: options.files,
        probe: options.probe,
        parts: options.library,
      }),
      rules,
      estimate: options.estimate,
    };
    options.presetPort?.bind({ db: deps.db, rules, clock: deps.clock });
    if (options.seed !== false) await seedPresets(deps.db, deps.clock.now(), options.systemPresets);
    await registerPresets(app, ctx, options);
    registerPlatformPresets(app, ctx);
    registerJobCreate(app, ctx);
    registerJobs(app, ctx);
    registerBatches(app, ctx);
    for (const contribute of options.contributions ?? []) contribute(app, ctx);
  };
}
