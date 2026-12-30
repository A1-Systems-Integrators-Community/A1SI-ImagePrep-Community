// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Exits 1 unless the `tsc` an npm script resolves is TypeScript 7 (the native compiler). Replaces
// `tsc --version | grep '^Version 7\.'`, which needs grep and so failed in cmd.exe on Windows.
import { spawnSync } from 'node:child_process';

const win = process.platform === 'win32';
const run = spawnSync('tsc', ['--version'], { encoding: 'utf8', shell: win });
if (run.status !== 0 || !/^Version 7\./.test(run.stdout.trim())) {
  console.error(`expected TypeScript 7, got: ${run.stdout.trim() || run.stderr.trim() || 'no tsc'}`);
  process.exit(1);
}
