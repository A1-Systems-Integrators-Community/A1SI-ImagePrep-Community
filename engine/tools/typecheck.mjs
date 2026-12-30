// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// TypeScript 7 type check, the same on every OS. It runs the TypeScript 7 package's own entry
// (`@typescript/native`, a Node script) with this Node: no .bin shim (two `tsc` binaries compete for node_modules/.bin)
// and no shell, so a repository path with spaces works on Windows.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { write as writeModules } from './modules.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tsc = path.join(root, 'node_modules', '@typescript', 'native', 'bin', 'tsc');
const run = (args, stdio) =>
  execFileSync(process.execPath, [tsc, ...args], { cwd: root, encoding: 'utf8', stdio });

const version = run(['--version'], ['ignore', 'pipe', 'inherit']).trim();
if (!version.startsWith('Version 7.')) {
  console.error(`typecheck: expected tsc 7, found "${version}" (npm --prefix engine ci)`);
  process.exit(1);
}
writeModules(root);
try {
  run(['-b'], 'inherit'); // the packages' sources, through the project references
  run(['-p', 'tsconfig.test.json'], 'inherit'); // tests and tooling
} catch {
  process.exit(1);
}
console.log(`typecheck: ${version}, packages and tests clean`);
