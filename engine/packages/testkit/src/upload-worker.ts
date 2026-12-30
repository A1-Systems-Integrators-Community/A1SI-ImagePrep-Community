// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The worker an imported file is parsed in, built for a test as `tools/build.mjs` builds it for the app: lean, by the
// same plugin. Built any other way it holds the whole app, database included, which a confined worker may not load.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, type Plugin } from 'esbuild';

const engineRoot = path.resolve(import.meta.dirname, '../../..');

/** Builds each entry (default: the app's, as `tasks-upload.mjs`) into `outdir`; a relative source is the engine's. */
export async function buildUploadWorker(
  outdir: string,
  entries: Record<string, string> = { 'tasks-upload': 'packages/tasks/src/worker/upload.ts' },
): Promise<void> {
  const { leanPackages } = (await import(
    pathToFileURL(path.join(engineRoot, 'tools', 'lean-packages.mjs')).href
  )) as { leanPackages: (root: string) => Plugin };
  await build({
    entryPoints: Object.fromEntries(
      Object.entries(entries).map(([name, file]) => [name, path.resolve(engineRoot, file)]),
    ),
    outdir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['sharp', 'onnxruntime-node', 'better-sqlite3'],
    banner: {
      js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
    plugins: [leanPackages(engineRoot)],
    logLevel: 'silent',
  });
}
