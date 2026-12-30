// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Runs the conformance CLI (packages/testkit/src/cli.ts): bundles it with esbuild into a temp folder, then calls it.
//   node engine/tools/conformance.mjs check | replay [--target stub|ts|child:<file>] | report | fuzz | record | serve ...
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'imageprep-conformance-'));
const file = path.join(out, 'cli.mjs');
try {
  await build({
    entryPoints: [path.join(root, 'packages/testkit/src/cli.ts')],
    outfile: file,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    external: ['sharp', 'onnxruntime-node', 'better-sqlite3'],
    banner: {
      js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
    logLevel: 'warning',
  });
  const { main } = await import(pathToFileURL(file).href);
  // import.meta.dirname inside the bundle is the temp folder, so the data folder is passed explicitly.
  process.exitCode = await main(process.argv.slice(2), undefined, path.join(root, 'conformance'));
} finally {
  fs.rmSync(out, { recursive: true, force: true });
}
