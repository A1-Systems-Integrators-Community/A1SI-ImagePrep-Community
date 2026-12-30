// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// @imageprep/modules: the package's only public surface. What a module adds to the engine, and what it is given.
//
// A module is a package in a folder of its own beside `packages/` that exports a `HostModule` (what it adds to the sidecar's
// process) and, if it has a part in the `pipeline` worker, a `PipelineModule` (`@imageprep/tasks`). **It is compiled into the
// bundle, never loaded**: `engine/tools/modules.mjs` writes the lists from what is on disk when the engine is built; no path,
// environment variable, data folder or network can add code.
import { hkdfSync } from 'node:crypto';
import type { Db, Migration } from '@imageprep/db';
import type { Jobs, QueueSpec } from '@imageprep/jobs';
import type { OptionPart, RoutesContribution, SystemPreset } from '@imageprep/jobs-api';
import {
  IMAGE_EXTENSIONS,
  IMAGE_FIELDS,
  IMAGE_TYPES,
  type LibraryPart,
} from '@imageprep/library-api';
import type { LibraryFiles } from '@imageprep/storage';
import type { ImagePart } from '@imageprep/tasks';

/** What the sidecar's composition hands a module when it opens (everything a module needs of the host process). */
export interface HostEnv {
  /** The application's database: every query a module makes filters on the organization. */
  db: Db;
  files: LibraryFiles;
  /** The open profile's data folder. */
  dataDir: string;
  /** A folder that all profiles of this install share, for a module's own files; it is there, for this user alone. */
  installDir: string;
  /** The data folder's temp root: where workers' folders and spools are made. */
  tempRoot: string;
  /** The bundle folder (`dist/`): worker entries are `workers/*.mjs` in it, `node_modules` beside it. */
  distDir: string;
  nodeModules: string;
  /** `development` only for the test launcher (`IMAGEPREP_ENV`); a packaged app is `desktop`. */
  env: 'development' | 'desktop';
  /** The `pipeline` queue's slots. */
  pipelineSlots: number;
  /** A key for the module's own use: 32 bytes, always the same for `label`. **For the host process**, never a worker. */
  deriveKey(label: string): Buffer;
  log: (line: string) => void;
}

/** What a module adds to the host process once opened. Every member is optional. */
export interface HostContribution {
  /** Registers the module's task bodies on the queue. */
  tasks?: (jobs: Jobs) => void;
  /** Routes the module adds (their context: `@imageprep/jobs-api`). */
  routes?: RoutesContribution;
  /** Processing options, in presets and jobs. */
  options?: OptionPart;
  /** Option sets the module offers to everyone, beside the engine's system presets. */
  systemPresets?: readonly SystemPreset[];
  /** Kinds of original, fields and filters of the picture list, rows that are purged with the pictures. */
  library?: LibraryPart;
  /** The module's part in the image and library tasks; its `id` is the module's. */
  images?: Omit<ImagePart, 'id'>;
}

/** A module's part in the sidecar's process. */
export interface HostModule {
  readonly id: string;
  /** Changes to the database, applied after the engine's own; each id starts with the module's (`<id>_0001_name`). */
  readonly migrations?: readonly Migration[];
  /** Queues of its own. */
  readonly queues?: readonly QueueSpec[];
  /** Called once while the app is composed, after the database is open. May not touch the network. */
  open(env: HostEnv): HostContribution;
}

/** The modules, opened. */
export interface OpenModules {
  /** Registers every module's tasks. */
  registerTasks(jobs: Jobs): void;
  readonly routes: readonly RoutesContribution[];
  readonly options: readonly OptionPart[];
  readonly systemPresets: readonly SystemPreset[];
  readonly library: readonly LibraryPart[];
  readonly images: readonly ImagePart[];
}

/** `HostEnv.deriveKey` over the install's secret key. */
export function keyDeriver(secretKey: string): (label: string) => Buffer {
  return (label) => {
    if (!secretKey) throw new Error('there is no secret key to derive from');
    return Buffer.from(hkdfSync('sha256', secretKey, '', `imageprep module ${label}`, 32));
  };
}

/** Refuses a list that is a mistake: an id twice, or a migration that is not named after its module. */
export function checkModules(modules: readonly HostModule[]): void {
  const seen = new Set<string>();
  for (const { id, migrations = [] } of modules) {
    if (seen.has(id)) throw new Error(`module ${id} is listed twice`);
    seen.add(id);
    for (const migration of migrations)
      if (!migration.id.startsWith(`${id}_`))
        throw new Error(`migration ${migration.id} is not named after module ${id}`);
  }
}

/** Refuses a name that two would answer to, the engine or modules: one of them would be passed over without a word. */
function checkLibrary(library: readonly LibraryPart[]): void {
  const once = (what: string, names: readonly string[], own: Iterable<string>) => {
    const taken = new Set(own);
    for (const name of names) {
      if (taken.has(name)) throw new Error(`a module's ${what} is taken already: ${name}`);
      taken.add(name);
    }
  };
  const kinds = library.flatMap((part) => part.kinds ?? []);
  once(
    'file extension',
    kinds.flatMap((kind) => [...kind.extensions]),
    IMAGE_EXTENSIONS,
  );
  once(
    'content type',
    kinds.map((kind) => kind.contentType),
    IMAGE_TYPES,
  );
  once(
    'picture field',
    library.flatMap((part) => Object.keys(part.imageFields ?? {})),
    IMAGE_FIELDS,
  );
}

export function openModules(modules: readonly HostModule[], env: HostEnv): OpenModules {
  checkModules(modules);
  const opened = modules.map((module) => ({ id: module.id, adds: module.open(env) }));
  const each = <K extends keyof HostContribution>(key: K) =>
    opened.flatMap(({ adds }) =>
      adds[key] ? [adds[key] as NonNullable<HostContribution[K]>] : [],
    );
  const library = each('library');
  checkLibrary(library);
  return {
    registerTasks(jobs) {
      for (const { adds } of opened) adds.tasks?.(jobs);
    },
    routes: each('routes'),
    options: each('options'),
    systemPresets: each('systemPresets').flat(),
    library,
    images: opened.flatMap(({ id, adds }) => (adds.images ? [{ ...adds.images, id }] : [])),
  };
}
