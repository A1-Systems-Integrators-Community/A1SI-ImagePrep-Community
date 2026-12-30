// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { limit } from '../../../test/machine.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
let dir: string | null = null;

/** Bundles the test worker once per test file; returns the `.mjs` path. */
export async function workerBundle(): Promise<string> {
  dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-jobs-test-'));
  await build({
    entryPoints: { worker: path.join(here, 'fixtures/worker.ts') },
    outdir: dir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    logLevel: 'silent',
  });
  return path.join(dir, 'worker.mjs');
}

export function removeBundle(): void {
  if (dir) rmSync(dir, { recursive: true, force: true });
}

/** Waits until `check` is true (polling every 20 ms). */
export async function until(
  check: () => boolean | Promise<boolean>,
  ms = limit(15_000),
): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
