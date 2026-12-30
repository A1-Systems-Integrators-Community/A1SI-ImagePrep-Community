// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** The checks a module brings for what it adds (a folder beside this file with a `checks.ts`), run on the same shell. */
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

/** What they are given of the smoke test that runs them. */
interface Tools {
  check: (name: string, ok: boolean) => void;
  /** Runs a script in the app's page. */
  run: <T>(js: string) => Promise<T>;
}

export interface StubTools extends Tools {
  /** Drops files on the window, as the system does. */
  drop: (files: string[]) => Promise<void>;
  /** A file of the person's, on the disk. */
  file: string;
}

export interface EngineTools extends Tools {
  /** What the next dialog for a file of the module's gives. */
  pick: (file: string) => void;
  /** The engine's own test files. */
  fixtures: string;
}

export interface OwnChecks {
  /** With the stand-in engine (`smoke-main.ts`), in each mode. */
  onStub(tools: StubTools, mode: string): Promise<void>;
  /** With the real engine and page (`smoke-engine.ts`). */
  onEngine(tools: EngineTools): Promise<void>;
}

/** Null where no folder has any. */
export function ownChecks(): OwnChecks | null {
  const file = readdirSync(__dirname)
    .map((name) => path.join(__dirname, name, 'checks.js'))
    .find((checks) => existsSync(checks));
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- a test's file that may not be there
  return file ? (require(file) as OwnChecks) : null;
}
