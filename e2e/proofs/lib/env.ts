// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Where the proofs read and write, and how big a run is. Everything here comes from the environment or the checkout:
 *
 *  - PROOF_LIBRARY_DIR  the library (default e2e/proofs/library, not in git)
 *  - PROOF_RUNS_DIR     where each run's report and outputs go (default e2e/proofs/runs, not in git)
 *  - PROOF_PROFILE      quick | standard | full: how much of the catalogue runs
 *  - PROOF_ONLY         a regular expression: only scenarios whose id or title match
 *  - PROOF_ENGINE_PORT  the engine's port (default 8014: the E2E suite's 8013 stays free, but see the note below)
 *  - PROOF_KEEP_OUTPUTS 0 to not write the processed files (reports and contact sheets stay)
 *
 * `make test-proofs` and `make test-e2e` both rebuild engine/dist, which the running engine reads its workers from: do not
 * start one while the other runs (`npx playwright test` in e2e/ builds nothing and may).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { moduleFolder } from '../../helpers/suite-module';

const here = path.dirname(fileURLToPath(import.meta.url));
export const PROOFS_DIR = path.resolve(here, '..');
export const REPO = path.resolve(PROOFS_DIR, '..', '..');

/** Where a module's folder says what it adds (`module.ts`). */
export const CONTRIB = path.join('lib', 'contrib.ts');
/** The name of the module's folder; null where there is none. */
export const MODULE = moduleFolder(PROOFS_DIR, CONTRIB);

export const MANIFEST_DIR = path.join(PROOFS_DIR, 'manifest');
export const LIBRARY_DIR = process.env.PROOF_LIBRARY_DIR ? path.resolve(process.env.PROOF_LIBRARY_DIR) : path.join(PROOFS_DIR, 'library');
export const RUNS_DIR = process.env.PROOF_RUNS_DIR ? path.resolve(process.env.PROOF_RUNS_DIR) : path.join(PROOFS_DIR, 'runs');

export type Profile = 'quick' | 'standard' | 'full';
const ORDER: Record<Profile, number> = { quick: 0, standard: 1, full: 2 };

export const PROFILE: Profile = (['quick', 'standard', 'full'] as const).includes(process.env.PROOF_PROFILE as Profile)
  ? (process.env.PROOF_PROFILE as Profile)
  : 'standard';

/** Does a scenario that wants `needs` run in this profile? */
export const inProfile = (needs: Profile = 'standard'): boolean => ORDER[PROFILE] >= ORDER[needs];

export const ONLY = process.env.PROOF_ONLY ? new RegExp(process.env.PROOF_ONLY, 'i') : null;
export const ENGINE_PORT = Number(process.env.PROOF_ENGINE_PORT ?? 8014);
export const KEEP_OUTPUTS = process.env.PROOF_KEEP_OUTPUTS !== '0';
export const TOKEN_FILE = path.join(REPO, '.dev', 'launch-token');

/** This run's folder, made once by playwright.config.ts (the variable carries it to the workers). */
export function runDir(): string {
  const dir = process.env.PROOF_RUN_DIR;
  if (!dir) throw new Error('PROOF_RUN_DIR is not set: run the proofs through e2e/proofs/playwright.config.ts (make test-proofs)');
  return dir;
}

export function newRunId(): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
  return `${stamp}-${platform}-${PROFILE}`;
}

export function machine(): Record<string, string | number> {
  const cpus = os.cpus();
  return {
    os: `${os.type()} ${os.release()}`,
    platform: `${process.platform}-${process.arch}`,
    cpu: `${cpus[0]?.model?.trim() ?? 'unknown'} x${cpus.length}`,
    memoryGiB: Math.round((os.totalmem() / 2 ** 30) * 10) / 10,
    node: process.version,
  };
}

export const outputsDir = (...parts: string[]): string => {
  const dir = path.join(runDir(), 'outputs', ...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
