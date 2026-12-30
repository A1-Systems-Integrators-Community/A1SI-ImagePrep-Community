// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The sidecar's composition: `@imageprep/http`'s engine factory plus the packages that have landed (each owner adds
// its line here). Library files and routes: one `LibraryFiles` serves the routes and the tasks.
// Jobs: one queue over the app's database, the worker runner it hands to its tasks, the routes of batches,
// presets and jobs, and the worker-backed scorer of the sync score route.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RunIn } from '@imageprep/contract';
import { DATABASE_FILE, createEngineApp, type RouteModule } from '@imageprep/http';
import { createJobs, pipelineSlots, workerMemoryCaps, type Jobs } from '@imageprep/jobs';
import { createPresetPort, jobsRoutes } from '@imageprep/jobs-api';
import {
  createContext,
  createTransfers,
  libraryRoutes,
  type LibraryContext,
} from '@imageprep/library-api';
import { keyDeriver, openModules, type OpenModules } from '@imageprep/modules';
import { fontconfigXml } from '@imageprep/pixels';
import { createRunIn, sweepWorkDirs } from '@imageprep/procs';
import { createLibrary, takeIfDue } from '@imageprep/storage';
import {
  createImageRun,
  createUpscaleSupport,
  registerLibraryTasks,
  registerScoringTasks,
  setWorkerFontPath,
  workerProbe,
  workerScoring,
} from '@imageprep/tasks';
import { MODEL_FILE } from '@imageprep/upscale';
import type { AppConfig, EngineApp } from './app.js';
import { ensurePrivate } from './data-dir.js';
import { BUILD_MIGRATIONS } from './migrations.js';
import { HOST_MODULES } from './modules.host.generated.js';
import { restoreRoutes } from './restore.js';
import { checkAndBackUp } from './start-check.js';

/** Set by `tools/build.mjs` (esbuild's `define`): the commit the bundle was built from. Absent when run from source. */
declare const __BUILD_COMMIT__: string | undefined;
const BUILD_COMMIT = typeof __BUILD_COMMIT__ === 'string' ? __BUILD_COMMIT__ : undefined;

/**
 * Where worker folders are made (`procs`' `tempRoot`): the data folder's `tmp`, never the OS temp folder. The library's
 * bundle scratch files share it; each sweep touches only its own names (`imageprep-worker-*` here, `bundle-*` there).
 */
export function workerTempRoot(dataDir: string): string {
  return path.join(dataDir, 'tmp');
}

/** How often the daily backup is looked at; it is taken only when the newest is 23 hours old. */
export const BACKUP_CHECK_MS = 60 * 60 * 1000;

export interface ComposeOptions {
  /** The folder of the bundle (`dist/`): the worker entries are `workers/*.mjs` in it, `node_modules` beside it. */
  distDir?: string;
  /** Where the workers' native modules are (default `node_modules` beside `distDir`). */
  nodeModules?: string;
  /** The built upscale model; default `models/` beside the bundle (packaged) or at the repository's root (development). */
  modelFile?: string | null;
  /** More routes: the development engine's (`dev/main.ts`). */
  routes?: readonly RouteModule[];
}

/** The model file the upscale step opens: `dist/models/` when packaged, else the repository's `models/`. */
export function findModelFile(distDir: string): string | null {
  for (const dir of [path.join(distDir, 'models'), path.join(distDir, '..', '..', 'models')]) {
    const file = path.join(dir, MODEL_FILE);
    if (existsSync(file)) return file;
  }
  return null;
}

/** `dist/` of this bundle: where `sidecar.mjs` and `workers/` are (from source, a folder with neither). */
function bundleDir(): string {
  return path.dirname(fileURLToPath(import.meta.url));
}

/**
 * The runner of worker children. A worker's entry is a bundled file (`dist/workers/<package>-<name>.mjs`); a kind
 * whose entry is not there (the engine run from source) has no worker, and a call for it is refused, never run
 * unconfined. The `pipeline` kind reads `node_modules` (sharp's natives, beside `dist/`) and the font's folder, and
 * starts with the engine's fontconfig (`pixels`' `fontconfigXml`), so a watermark is the same bytes on every OS.
 */
export function createWorkerRunIn(
  dataDir: string,
  distDir: string,
  log: (line: string) => void,
  nodeModulesDir: string = path.join(distDir, '..', 'node_modules'),
): { runIn: RunIn; fontPath: string | null } {
  const entries: Partial<Record<'parse' | 'pipeline', string>> = {};
  // the upload's parse: `tasks`' entry, since it reads EXIF (`procs`' own built-in reads headers only)
  const parse = path.join(distDir, 'workers', 'tasks-upload.mjs');
  const pipeline = path.join(distDir, 'workers', 'sidecar-pipeline.mjs');
  if (existsSync(parse)) entries.parse = parse;
  else log('No parse worker bundle beside the sidecar: imports are refused.');
  if (existsSync(pipeline)) entries.pipeline = pipeline;
  else log('No pipeline worker bundle beside the sidecar: jobs that decode images cannot run.');
  // `assets/` holds what a worker reads by path: the watermark font (`pixels`) and the face model (`cv`, which finds
  // it at `../assets/` from its own bundle). Node's permission model grants reads of listed paths only.
  const assets = path.join(distDir, 'assets');
  const fontPath = path.join(assets, 'DejaVuSans.ttf');
  const hasFont = existsSync(fontPath);
  const runIn = createRunIn({
    entries,
    tempRoot: workerTempRoot(dataDir),
    readPaths: {
      pipeline: [nodeModulesDir, ...(existsSync(assets) ? [assets] : [])],
    },
    fontconfigXml,
  });
  return { runIn, fontPath: hasFont ? fontPath : null };
}

export async function composeApp(
  config: AppConfig,
  options: ComposeOptions = {},
): Promise<EngineApp> {
  // From here on the disk decides how long it takes: the library's folders are looked through, then the database
  config.onStep?.('checking');
  // The folders of workers whose host died (a crash, a SIGKILL): nothing removed them at the time.
  const swept = sweepWorkDirs(workerTempRoot(config.dataDir));
  if (swept.length) config.log(`Removed ${swept.length} worker folders left by an earlier run.`);
  // For the modules' own files: nothing of the engine's goes in it
  if (HOST_MODULES.length > 0)
    ensurePrivate(config.installDir, undefined, undefined, 'folder all profiles share');
  const files = createLibrary({ root: path.join(config.dataDir, 'library') });
  await files.start();
  const databasePath = path.join(config.dataDir, DATABASE_FILE);
  // Before the database is opened and migrated: refuses a newer version's, and never migrates without a backup.
  await checkAndBackUp({
    databasePath,
    dataDir: config.dataDir,
    log: config.log,
    onStep: config.onStep,
  });
  const presetPort = createPresetPort();
  // The running imports and exports: whatever replaces or closes the database stops them first
  const transfers = createTransfers();
  const distDir = options.distDir ?? bundleDir();
  // One worker's memory cap by queue, from the machine and the slots (never above the queue ceilings), used by the queue,
  // the admission estimate (`ctx.memoryBytes`) and the sync scorer.
  const slots = pipelineSlots();
  const caps = workerMemoryCaps({ quick: 1, pipeline: slots });
  const nodeModules = options.nodeModules ?? path.join(distDir, '..', 'node_modules');
  const { runIn, fontPath } = createWorkerRunIn(config.dataDir, distDir, config.log, nodeModules);
  setWorkerFontPath(fontPath ?? undefined);
  // Everything that reads an upload's header or EXIF: the app's process never does.
  const probe = workerProbe(runIn, { log: config.log });
  const upscaleEntry = path.join(distDir, 'workers', 'upscale-upscale.mjs');
  const upscale = createUpscaleSupport({
    dataDir: config.dataDir,
    tempRoot: workerTempRoot(config.dataDir),
    entry: existsSync(upscaleEntry) ? upscaleEntry : null,
    nodeModules,
    modelFile: options.modelFile === undefined ? findModelFile(distDir) : options.modelFile,
    pipelineSlots: slots,
    log: config.log,
  });
  let jobs: Jobs | undefined;
  // The daily backup's timer and the one in progress: the restore command stops both (its reader holds a snapshot).
  let timer: NodeJS.Timeout | undefined = undefined;
  let backingUp: Promise<unknown> = Promise.resolve();
  const stopBackups = async () => {
    clearInterval(timer);
    await backingUp;
  };
  let libraryContext: LibraryContext | undefined;
  let modules: OpenModules | undefined;
  const app = await createEngineApp(config, {
    gitSha: BUILD_COMMIT,
    migrations: BUILD_MIGRATIONS,
    jobs: (db) => {
      jobs = createJobs({
        db,
        runIn,
        queues: HOST_MODULES.flatMap((m) => m.queues ?? []),
        slots: { pipeline: slots },
        memoryLimits: caps,
        log: config.log,
      });
      upscale.register(jobs);
      modules = openModules(HOST_MODULES, {
        db,
        files,
        dataDir: config.dataDir,
        installDir: config.installDir,
        tempRoot: workerTempRoot(config.dataDir),
        distDir,
        nodeModules,
        env: config.env,
        pipelineSlots: slots,
        deriveKey: keyDeriver(config.secrets.SECRET_KEY),
        log: config.log,
      });
      registerScoringTasks(jobs, {
        db,
        files,
        kinds: modules.library.flatMap((p) => p.kinds ?? []),
      });
      createImageRun({
        db,
        files,
        upscale,
        tempRoot: workerTempRoot(config.dataDir),
        pipelineSlots: slots,
        parts: modules.images,
        log: config.log,
      }).register(jobs);
      registerLibraryTasks(jobs, {
        db,
        files,
        tempRoot: workerTempRoot(config.dataDir),
        libraryContext: () => libraryContext!,
        parts: modules.images,
      });
      modules.registerTasks(jobs);
      return jobs;
    },
    routes: [
      ...(options.routes ?? []),
      restoreRoutes({
        dataDir: config.dataDir,
        databasePath,
        stopWork: async () => {
          await transfers.stop();
          await stopBackups();
          await jobs!.stop();
        },
        log: config.log,
      }),
      // the modules open with the database, inside `createEngineApp`: these read them when the routes are registered
      (_server, deps) => {
        libraryContext = createContext(deps, { files, probe, parts: modules!.library });
      },
      (server, deps) =>
        libraryRoutes({
          files,
          probe,
          parts: modules!.library,
          transfers,
          presets: presetPort.port,
          scoring: workerScoring(runIn, { memoryBytes: Math.min(2 * 1024 ** 3, caps.pipeline) }),
        })(server, deps),
      // the queue is built with the database, inside `createEngineApp`: the module reads it from its deps
      (server, deps) =>
        jobsRoutes({
          jobs: deps.jobs as Jobs,
          files,
          probe,
          presetPort,
          estimate: upscale.estimate,
          library: modules!.library,
          options: modules!.options,
          contributions: modules!.routes,
          systemPresets: modules!.systemPresets,
        })(server, deps),
    ],
  });
  await jobs!.start();
  // The daily backup reads the file through its own read-only connection, never the app's (an open `tx` there).
  timer = setInterval(() => {
    backingUp = takeIfDue({ databasePath, dataDir: config.dataDir }).catch((error: unknown) =>
      config.log(`Daily backup failed: ${error instanceof Error ? error.name : 'error'}`),
    );
  }, BACKUP_CHECK_MS);
  timer.unref();
  return {
    ...app,
    close: async () => {
      // First, and alongside the rest: a stopped export removes its partial file within the shell's kill timeout
      const stopped = transfers.stop();
      await stopBackups();
      // running tasks are put back on the queue before the database goes
      await jobs!.stop();
      await stopped;
      await app.close();
    },
  };
}
