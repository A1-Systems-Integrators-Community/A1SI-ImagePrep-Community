// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The esbuild plugin of the upload's parse worker, used by the build (`build.mjs`) and by the tests that build that
// worker (`@imageprep/testkit`, `buildUploadWorker`), so that a test runs the bundle the app has.
//
// The worker is started once per upload and takes three small functions from packages whose indexes reach the whole app
// (`library-api`: routes, the database). The engine's own modules are declared free of side effects for this entry, so
// only what it calls is bundled (73 KB instead of 3 MB). It must stay so: a bundle that holds the database imports
// `node:sqlite`, which a confined worker does not have (`procs/src/profiles.ts`), and then no file can be imported.
import path from 'node:path';
import { workspacePackages } from './modules.mjs';

/** @param {string} root the engine's folder */
export const leanPackages = (root) => ({
  name: 'lean-packages',
  setup(b) {
    const ours = workspacePackages(root).map((p) => p.dir + path.sep);
    b.onResolve({ filter: /.*/ }, async (args) => {
      if (args.pluginData === 'lean-packages' || args.kind === 'entry-point') return undefined;
      const resolved = await b.resolve(args.path, {
        importer: args.importer,
        kind: args.kind,
        resolveDir: args.resolveDir,
        pluginData: 'lean-packages',
      });
      if (
        resolved.errors.length ||
        resolved.external ||
        !ours.some((dir) => resolved.path.startsWith(dir))
      ) {
        return resolved;
      }
      return { ...resolved, sideEffects: false };
    });
  },
});
