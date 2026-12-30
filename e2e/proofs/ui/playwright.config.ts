// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The UI proofs: the library's files through the app as a person uses it, on the E2E suite's stack (engine 8013, UI
 * 3004), with a data folder that is kept, so `make proofs-browse RUN=<id>` opens the result. `make test-proofs-ui`.
 */
import { defineConfig, devices } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { RUNS_DIR, newRunId } from '../lib/env';

if (!process.env.E2E_RUN_DIR) {
  const dir = path.join(RUNS_DIR, newRunId().replace(/-[a-z]+$/, '-ui'));
  if (!process.argv.includes('--list')) fs.mkdirSync(dir, { recursive: true });
  process.env.E2E_RUN_DIR = dir;
}
const run = process.env.E2E_RUN_DIR;

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.ui.ts',
  globalSetup: '../../global-setup.ts',
  outputDir: path.join(run, 'ui-failures'),
  timeout: 15 * 60_000,
  expect: { timeout: 30_000 },
  workers: 1,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: path.join(run, 'ui-results.json') }]],
  webServer: {
    command: 'node ../../stack/start.mjs',
    url: 'http://localhost:3004',
    timeout: 240_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 15_000 },
  },
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://localhost:3004',
    viewport: { width: 1440, height: 960 },
    trace: 'off',
    screenshot: 'only-on-failure',
  },
});
