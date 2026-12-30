// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Criterion 4 of the conformance report: the Playwright suite against the engine. The run itself is made by hand
// (`make test-e2e-report`); this reports the suite's size and whether the runner is wired.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Item } from './report.js';

/** `playwright test --list` over `e2e/`: the number of tests the suite really declares (loops included), or null. */
export function listedPlaywrightTests(repo: string): { tests: number; files: number } | null {
  const bin = path.join(
    repo,
    'e2e',
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'playwright.cmd' : 'playwright',
  );
  if (!fs.existsSync(bin)) return null;
  const run = spawnSync(bin, ['test', '--list'], {
    cwd: path.join(repo, 'e2e'),
    encoding: 'utf8',
    timeout: 120_000,
    shell: process.platform === 'win32',
  });
  const m = /Total: (\d+) tests? in (\d+) files?/.exec(run.stdout ?? '');
  return m ? { tests: Number(m[1]), files: Number(m[2]) } : null;
}

/**
 * The suite's size and the runner's wiring. The criterion is every test the suite declares, so the
 * count comes from `playwright test --list` when e2e/ is installed.
 */
export function playwrightItems(
  repo: string,
  listed: { tests: number; files: number } | null = listedPlaywrightTests(repo),
): Item[] {
  const e2e = path.join(repo, 'e2e');
  // The specs of `e2e/playwright.config.ts`: the suite's own, and those of a module's folder (one with a `module.ts`)
  const own = fs.existsSync(e2e)
    ? fs.readdirSync(e2e).filter((dir) => fs.existsSync(path.join(e2e, dir, 'module.ts')))
    : [];
  const specs = ['', ...own].flatMap((dir) => {
    const from = path.join(e2e, dir);
    if (!fs.existsSync(from)) return [];
    return fs
      .readdirSync(from)
      .filter((f) => f.endsWith('.spec.ts'))
      .map((f) => path.join(dir, f));
  });
  let literal = 0;
  let skipped = 0;
  for (const f of specs) {
    const text = fs.readFileSync(path.join(e2e, f), 'utf8');
    literal += [...text.matchAll(/^\s*test\(/gm)].length;
    skipped += [...text.matchAll(/\btest(?:\.describe)?\.(skip|fixme)\(/g)].length;
  }
  const total = listed?.tests ?? literal;
  const read = (rel: string) => {
    const file = path.join(repo, rel);
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  };
  const wiring: [string, boolean][] = [
    [
      'e2e/stack/start.mjs starts the engine sidecar',
      /engineCommand\(/.test(read('e2e/stack/start.mjs')),
    ],
    [
      'e2e/helpers/account.ts resets the account through the engine',
      /reset-account\.mjs/.test(read('e2e/helpers/account.ts')),
    ],
    ['scripts/run-e2e.sh runs make test-e2e', /make -s test-e2e/.test(read('scripts/run-e2e.sh'))],
  ];
  const missing = wiring.filter(([, ok]) => !ok).map(([what]) => what);
  return [
    {
      line: `Playwright runner points the suite at the engine: ${wiring.length - missing.length} of ${wiring.length} parts in place`,
      status: missing.length ? 'failed' : 'met',
      detail: missing,
    },
    {
      line: listed
        ? `suite size: ${listed.tests} tests in ${listed.files} files (playwright --list), ${skipped} skipped or fixme`
        : `suite size: ${literal} literal test() calls in ${specs.length} files (e2e/ is not installed, so loops are not counted), ${skipped} skipped or fixme`,
      status: skipped ? 'failed' : 'met',
      detail: skipped ? ['a skipped or fixme spec is not a pass (criterion 4)'] : [],
    },
    {
      line: `Playwright against the engine: all ${total} tests, twice in a row, are not run by this report`,
      status: 'pending',
      owner: 'run by hand',
      detail: ['run: make test-e2e-report'],
    },
  ];
}
