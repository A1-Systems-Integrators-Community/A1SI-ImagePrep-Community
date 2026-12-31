// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Builds the upscale model: `node engine/tools/upscale-model.mjs [--out <dir>] [--checkpoint <file>]`,
// which `make engine-model` runs. Bundles packages/upscale/src/model-cli.ts with esbuild into a private temporary
// folder and runs it with this Node; the conversion is TypeScript, no Python.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-model-'));
let code;
try {
  const outfile = path.join(dir, 'model.mjs');
  buildSync({
    entryPoints: [path.join(root, 'packages/upscale/src/model-cli.ts')],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    logLevel: 'warning',
  });
  const result = spawnSync(process.execPath, [outfile, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, IMAGEPREP_REPO_ROOT: path.resolve(root, '..') },
  });
  code = result.status ?? 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exitCode = code;
