// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The proof suite: Playwright's runner over the real engine, no browser. It is not part of the E2E suite
 * (`*.proof.ts`, not `*.spec.ts`; the main config never sees it). `make test-proofs`; README.md beside this file.
 */
import { defineConfig } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ENGINE_PORT, RUNS_DIR, newRunId } from './lib/env';

// This run's folder: made once by the process that loads this file first; the web server and the workers inherit it.
if (!process.env.PROOF_RUN_DIR) {
  const dir = path.join(RUNS_DIR, newRunId());
  // `--list` (the catalogue) loads this file too: it must not leave an empty run folder behind.
  if (!process.argv.includes('--list')) fs.mkdirSync(dir, { recursive: true });
  process.env.PROOF_RUN_DIR = dir;
}

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.proof.ts',
  timeout: 20 * 60_000,
  expect: { timeout: 15_000 },
  retries: 0,
  workers: 1,
  fullyParallel: false,
  reporter: [['list'], ['./lib/proof-reporter.ts']],
  // The gate answers 403 until a token comes: Playwright counts that as up.
  webServer: {
    command: 'node stack.mjs',
    url: `http://127.0.0.1:${ENGINE_PORT}/health/`,
    timeout: 240_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 15_000 },
    stdout: 'pipe',
    stderr: 'pipe',
  },
  use: { trace: 'off', screenshot: 'off' },
});
