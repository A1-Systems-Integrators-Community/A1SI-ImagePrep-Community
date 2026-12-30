// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The SPDX header codemod: `node scripts/spdx.mjs --check` lists every tracked source file without the
// header and exits 1; `node scripts/spdx.mjs --write` adds it and is idempotent. Which files carry a header, and what it
// says, is scripts/lib/spdx-header.mjs; the rest is covered by REUSE.toml. `--root <dir>` runs it on another checkout.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply, status, styleOf } from './lib/spdx-header.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The tracked files of a checkout that exist on disk, repository-relative with forward slashes. */
export function trackedFiles(root) {
  const out = execFileSync('git', ['-C', root, 'ls-files', '-z'], { maxBuffer: 1 << 28 }).toString('utf8');
  return out.split('\0').filter((f) => f && fs.existsSync(path.join(root, f)));
}

/** `[{file, status}]` for every file that should carry a header and does not carry today's. */
export function findProblems(root) {
  const problems = [];
  for (const file of trackedFiles(root)) {
    if (!styleOf(file)) continue;
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const state = status(text, file);
    if (state !== 'ok') problems.push({ file, status: state });
  }
  return problems;
}

/** Rewrites the files `findProblems` lists; returns them. */
export function writeHeaders(root) {
  const problems = findProblems(root);
  for (const { file } of problems) {
    const full = path.join(root, file);
    fs.writeFileSync(full, apply(fs.readFileSync(full, 'utf8'), file));
  }
  return problems;
}

function main(argv) {
  const args = argv.slice(2);
  const rootAt = args.indexOf('--root');
  const root = path.resolve(rootAt >= 0 ? args[rootAt + 1] : path.join(here, '..'));
  if (args.includes('--check')) {
    const problems = findProblems(root);
    if (!problems.length) {
      console.log('spdx: every source file has the SPDX header');
      return 0;
    }
    console.error(`spdx: ${problems.length} file(s) without today's header (run: make spdx)`);
    for (const { file, status: state } of problems) console.error(`  ${state.padEnd(7)} ${file}`);
    return 1;
  }
  if (args.includes('--write')) {
    const changed = writeHeaders(root);
    console.log(`spdx: ${changed.length} file(s) written`);
    return 0;
  }
  console.error('usage: node scripts/spdx.mjs --check | --write [--root <dir>]');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = main(process.argv);
