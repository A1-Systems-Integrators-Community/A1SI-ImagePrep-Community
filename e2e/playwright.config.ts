// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { defineConfig, devices } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { STACK } from './helpers/stack';

// This run's own temporary folder (mode 0700): the data folder and the stack's log. Made once, by the process that
// loads this file first; the web server and the workers inherit the variable.
process.env.E2E_RUN_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), 'imageprep-e2e-'));

const isCI = !!process.env.CI;

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.spec.ts',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  retries: 0,
  workers: 1,
  // Stack three reporters:
  //  - list (or github in CI): live console output during execution
  //  - html: standard interactive HTML report at test-reports/playwright-html/
  //  - comprehensive: custom Markdown + JSON + live.log under test-reports/
  reporter: [
    [isCI ? 'github' : 'list'],
    ['html', { outputFolder: 'test-reports/playwright-html', open: 'never' }],
    ['./reporters/comprehensive-reporter.ts'],
  ],
  globalSetup: './global-setup.ts',

  // The native stack (stack/start.mjs): a fresh data folder, the engine's development test launcher and the
  // Vite dev server.
  webServer: {
    command: 'node stack/start.mjs',
    url: STACK.frontendUrl,
    timeout: 180_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    stdout: 'ignore',
    stderr: 'pipe',
  },

  use: {
    // The dev stack (helpers/stack.ts)
    baseURL: STACK.frontendUrl,
    // A trace would hold the launch token; helpers/fixtures.ts refuses every other mode.
    trace: 'off',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
