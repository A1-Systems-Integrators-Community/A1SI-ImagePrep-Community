// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The API check (`make test-e2e-engine ENGINE=stub|ts`): Playwright's runner over the engine `engine/stack.mjs`
 * starts, with no frontend and no browser. It is not part of the suite (`*.check.ts`, not `*.spec.ts`; the main
 * config never sees it).
 */
import { defineConfig } from '@playwright/test';
import { PORTS } from './stack.mjs';

const engine = process.env.ENGINE ?? 'stub';
const port = PORTS[engine as keyof typeof PORTS] ?? PORTS.stub;

export default defineConfig({
  testDir: '.',
  testMatch: '**/*.check.ts',
  timeout: 120_000,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  // The gate answers 403 until a token comes: Playwright counts that as up.
  webServer: {
    command: 'node stack.mjs',
    url: `http://127.0.0.1:${port}/health/`,
    timeout: 180_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ENGINE: engine },
  },
  metadata: { engine },
});
