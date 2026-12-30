// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// @imageprep/library-api: the package's only public surface.
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { RouteModule } from '@imageprep/http';
import { appFolder, type LibraryFiles } from '@imageprep/storage';
import { createFileSigner } from './file-urls.js';
import type { LibraryContext, PresetPort } from './format.js';
import type { LibraryPart } from './parts.js';
import type { UploadProbe } from './probe.js';
import { sweepTmp } from './tmp-sweep.js';
import { createTransfers, type Transfers } from './transfers.js';
import { registerFiles } from './routes/files.js';
import { registerImages } from './routes/images.js';
import { registerMain } from './routes/main.js';
import { registerScoring, type ScoringPort } from './routes/scoring.js';
import { registerTagsAndFolders } from './routes/tags-folders.js';
import { registerTransfers } from './routes/transfers.js';
import { DEFAULT_LIMITS, type Limits } from './safety.js';

export * from './download-names.js';
export * from './file-urls.js';
export { HEAD_LENGTH, extensionOf, kindOf, type FileKind } from './kinds.js';
export { IMAGE_EXTENSIONS } from './folder-scan.js';
export { IMAGE_TYPES } from './ingest.js';
export type { DeletableRows, DependentFile, ImageFilter, LibraryPart } from './parts.js';
export {
  DEFAULT_LIMITS,
  ImageSafetyError,
  outputCapBytes,
  validateImageDimensions,
} from './safety.js';
export { createTransfers, type Transfers, type TransferStatus } from './transfers.js';
export type { Limits } from './safety.js';
export { headerProbe, headerProbeWith, ProbeRefusal, type UploadExifPort } from './probe.js';
export type { UploadProbe, ProbeResult } from './probe.js';
export type { ScoringPort } from './routes/scoring.js';
export { PLATFORM_DIMENSIONS, WIDTH_ONLY_NAMES } from './routes/files.js';
export { purgeDeleted, expiredOrganizations, cutoff, RETENTION_MS } from './retention.js';
export type { PurgeResult } from './retention.js';
export { undelete, lostDeleted, purgeAt } from './undelete.js';
export type { LibraryContext, PresetPort } from './format.js';
export {
  apiDate,
  fileUrl,
  bodyUuid,
  isRecord,
  newId,
  nowDb,
  parseJson,
  pathUuid,
  requestOrigin,
  uuidOut,
} from './format.js';
export { liveBatchImages, liveImageCount } from './batch-members.js';
export { createdBounds, likePattern, pictureFilters } from './filters.js';
export {
  historyJson,
  IMAGE_FIELDS,
  imagesJson,
  outputJson,
  tagJson,
  THUMBNAIL_SIZES,
} from './serialize.js';
export type { ImageRow, OutputRow, HistoryRow } from './serialize.js';
export { paginate, PAGE_SIZE, type PageQuery, type PageRow } from './pagination.js';
export { createContext };

export interface LibraryApiOptions {
  /** The storage package's library. */
  files: LibraryFiles;
  /** The upload probe; the sidecar passes the parse worker's. No default: nothing parses in the app's process unless
   *  the caller says so (tests pass `headerProbe`). */
  probe: UploadProbe;
  limits?: Partial<Limits>;
  scoring?: ScoringPort;
  presets?: PresetPort;
  /** What the modules add. */
  parts?: readonly LibraryPart[];
  /** The running imports and exports; the sidecar passes its own, to stop them as it closes. */
  transfers?: Transfers;
}

function createContext(
  deps: Parameters<RouteModule>[1],
  options: LibraryApiOptions,
): LibraryContext {
  const { dataDir, installDir } = deps.config;
  const parts = options.parts ?? [];
  return {
    deps,
    files: options.files,
    probe: options.probe,
    limits: { ...DEFAULT_LIMITS, ...options.limits },
    signer: createFileSigner({
      secretKey: deps.config.secrets.secretKey,
      launchToken: '',
      generation: () => deps.auth.generation(),
    }),
    // a folder that is not there would count as the whole disk (`insideDataDir`), and has nothing in it to keep
    dataDirs: [
      appFolder(dataDir),
      options.files.root,
      ...(existsSync(installDir) ? [installDir] : []),
    ],
    tmpDir: path.join(dataDir, 'tmp'),
    presets: options.presets,
    parts,
    kinds: parts.flatMap((part) => part.kinds ?? []),
    transfers: options.transfers ?? createTransfers(),
    async enqueue(name, args) {
      await deps.jobs.enqueue(name, args);
    },
  };
}

/** A route module's context: `createContext` plus the file signer bound to this launch's token (the gate holds it).
 *  Other route packages (jobs-api) serialize images and sign links through it. */
export function routeContext(
  app: Parameters<RouteModule>[0],
  deps: Parameters<RouteModule>[1],
  options: LibraryApiOptions,
): LibraryContext {
  const ctx = createContext(deps, options);
  ctx.signer = createFileSigner({
    secretKey: deps.config.secrets.secretKey,
    launchToken: app.launch.token,
    generation: () => deps.auth.generation(),
  });
  return ctx;
}

/** The library's routes: tags, folders, images, the file proxy, downloads, scoring, the main-token
 *  routes (import by path, the `.imageprep` bundle) and their progress and cancel. */
export function libraryRoutes(options: LibraryApiOptions): RouteModule {
  return async (app, deps) => {
    const ctx = routeContext(app, deps, options);
    await mkdir(ctx.tmpDir, { recursive: true, mode: 0o700 });
    // a crash leaves bundle scratch files behind; the library's own sweep never sees this folder
    await sweepTmp(ctx.tmpDir);
    registerTagsAndFolders(app, ctx);
    registerImages(app, ctx);
    registerFiles(app, ctx);
    registerScoring(app, ctx, options.scoring);
    registerMain(app, ctx);
    registerTransfers(app, ctx);
  };
}
