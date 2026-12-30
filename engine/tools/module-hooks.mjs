// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What the modules of this tree (tools/modules.mjs) add to the package: each module's `tools/package.mjs`, if it has one,
// loaded by the stage, the audit, the notices and the smoke test. Build tooling only: nothing of the app loads code at run
// time. A hooks file must not import the tools that import this one.
//
// Its default export, every member optional:
//   requiredFiles(platform)        files a package's engine folder must hold
//   audit({ app, engine, platform, check })   more audit checks
//   forbidden                      `[pattern, what]`: more text that never ships, wherever it appears
//   stage({ out, os, cpu, log })   before anything is written: what the module needs (it throws when that is missing);
//                                  returns { skip(sourcePath, dist), install(), context }
//   notices                        { dir, extra, versionOf, preamble(context), sections({ os, context }) }
//   smoke                          the job file the smoke test runs with the packaged Node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { presentModules } from './modules.mjs';

const engineRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** `[{ id, ...hooks }]` for the modules the tree at `root` holds, by name. */
export async function moduleHooks(root = engineRoot) {
  const found = [];
  for (const { name, dir } of presentModules(root)) {
    const file = path.join(dir, 'tools', 'package.mjs');
    if (fs.existsSync(file))
      found.push({ id: name, ...(await import(pathToFileURL(file).href)).default });
  }
  return found;
}
