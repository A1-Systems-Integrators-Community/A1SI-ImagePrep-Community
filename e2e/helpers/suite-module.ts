// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * A module of the suite: a folder of its own beside this one, with a `module.ts` and specs that run with the others. The
 * suite finds it by that shape, as the page, the shell and the proofs find theirs.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export interface SuiteModule {
  /** Runs before the first spec, on the stack that was started: what it throws ends the run. */
  checkStack?(): Promise<void>;
}

/** The name of the folder in `parent` that has the file `entry`, or null; a second one is an error. */
export function moduleFolder(parent: string, entry: string): string | null {
  const found = fs
    .readdirSync(parent, { withFileTypes: true })
    .filter((each) => each.isDirectory() && fs.existsSync(path.join(parent, each.name, entry)))
    .map((each) => each.name);
  if (found.length > 1) throw new Error(`${parent} takes one module: ${found.join(', ')}`);
  return found[0] ?? null;
}

/** What `entry` of the module in `parent` exports; an empty object where there is none. */
export async function loadModule<T extends object>(parent: string, entry: string): Promise<Partial<T>> {
  const folder = moduleFolder(parent, entry);
  if (folder === null) return {};
  return (await import(pathToFileURL(path.join(parent, folder, entry)).href)) as T;
}

const E2E = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const suiteModule = (): Promise<SuiteModule> => loadModule<SuiteModule>(E2E, 'module.ts');
