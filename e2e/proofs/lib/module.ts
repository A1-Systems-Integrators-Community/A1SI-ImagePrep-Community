// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The proofs' connection to a module: a folder beside `lib/` with a `lib/contrib.ts`, whose own `*.proof.ts` files run with
 * the others. What it adds to the proofs here is this interface, and every part is optional.
 *
 * A contrib.ts may import types from anywhere in the proofs, and values only from files that do not import this one: a
 * value import back would leave the two waiting for each other while this file loads.
 */
import { loadModule } from '../../helpers/suite-module';
import type { Api, Json } from './api';
import { CONTRIB, MODULE, PROOFS_DIR } from './env';
import type { ExifEntry, Inspected } from './inspect';
import { Library, loadItems, type LibItem } from './library';
import type { Recorder } from './recorder';
import type { JobScenario, Variant } from './scenario';

/** What every import and output is checked for besides: its score, its likeness to the source, its metadata. */
export type Usual = 'score' | 'source' | 'metadata';

/** What a module adds to a scenario here. */
export interface Extension {
  /** What the scenario is then called. */
  title?: string;
  /** More files. */
  items?(lib: Library): LibItem[];
  /** More options of its job. */
  options?: Json;
  /** Variants that run before its own. */
  variants?: Variant[];
  /** Measurements over the finished runs, after its own. */
  aggregate?: JobScenario['aggregate'];
}

export interface LibraryNeed {
  what: string;
  min: number;
  pred: (item: LibItem) => boolean;
}

export interface ProofModule {
  /** Files of its own, which its scenarios take. */
  library?: Library;
  /** The names of its groups of scenarios, by the letter their ids start with. */
  groups?: Readonly<Record<string, string>>;
  /** By the scenario's id. */
  extend?: Readonly<Record<string, Extension>>;
  /** What the library must hold for the module's scenarios (L04), and tables about it. */
  coverage?: { needs: LibraryNeed[]; tables(rec: Recorder): void };
  /** Runs before the scenarios, on the engine that was started: what it throws ends the run. */
  checkEngine?(api: Api): Promise<void>;
  /** More facts read from a file's bytes, kept with the others (it declares their fields on `Inspected`). */
  inspect?(bytes: Buffer, exif: readonly ExifEntry[]): Promise<Partial<Inspected>>;
  /** More checks of every output. */
  baseline?(out: Inspected, check: (name: string, ok: boolean, detail?: string) => void): void;
  /** True where its scenarios look at one of the usual things in their own way. */
  looksAt?(what: Usual, item: LibItem, options?: Json): boolean;
  /** The UI proofs: pages it adds, by their path, and the batches its flows make that hold a PNG picture (U9). */
  ui?: { pages: string[]; pngBatches: string[] };
}

const contrib = MODULE === null ? {} : await loadModule<{ proofModule: ProofModule }>(PROOFS_DIR, CONTRIB);

export const proofModule: ProofModule = contrib.proofModule ?? {};

/** The files a module adds to the scenario `id`. */
export const addedTo = (id: string, lib: Library): LibItem[] => proofModule.extend?.[id]?.items?.(lib) ?? [];

/** The proof library. */
export const openLibrary = (): Library => new Library(loadItems());

/** Every file on the disk that belongs to it, a module's too: what the report and the L scenarios are about. */
export const everyItem = (): LibItem[] => [...loadItems(), ...(proofModule.library?.items ?? [])];
