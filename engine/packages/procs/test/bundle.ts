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
const src = path.join(here, '../src');
let dir: string | null = null;

export interface Bundles {
  worker: string;
  host: string;
  decoder: string;
  /** The built-in workers, as `dist/workers/` has them. */
  parse: string;
}

/** Bundles the fixtures and the built-in workers once per test file; the paths are `.mjs` files. */
export async function bundles(): Promise<Bundles> {
  dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-procs-test-'));
  await build({
    entryPoints: {
      worker: path.join(here, 'fixtures/worker.ts'),
      host: path.join(here, 'fixtures/host.ts'),
      decoder: path.join(here, 'fixtures/decoder.ts'),
      parse: path.join(src, 'worker/parse.ts'),
    },
    outdir: dir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    logLevel: 'silent',
  });
  const file = (name: string) => path.join(dir as string, `${name}.mjs`);
  return {
    worker: file('worker'),
    host: file('host'),
    decoder: file('decoder'),
    parse: file('parse'),
  };
}

export function removeBundles(): void {
  if (dir) rmSync(dir, { recursive: true, force: true });
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function until(check: () => boolean, ms = limit(10_000)): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
