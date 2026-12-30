// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { defineConfig } from 'vitest/config';
import { limit, machine } from './test/machine.mjs';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts', '*/*/test/**/*.test.ts', 'conformance/test/**/*.test.ts'],
    environment: 'node',
    // The engine's fontconfig in every test process's starting environment (Windows reads only that one).
    // The last one says which tests did not run here, and why.
    globalSetup: ['./test/fontconfig-setup.ts', './test/modules-setup.ts', './test/not-run.mjs'],
    // Two on a computer that is shared (test/machine.mjs)
    maxWorkers: machine.workers,
    testTimeout: limit(20_000),
    hookTimeout: limit(10_000),
    coverage: {
      provider: 'v8',
      // Every package's source counts, loaded or not, so an untested file shows as 0%.
      include: ['*/*/src/**/*.ts'],
      all: true,
      reporter: ['text-summary', 'json'],
      // No global thresholds here: tools/coverage-gate.mjs gates per package (90% while building, 95% when ready),
      // because a global figure over mostly empty packages would pass or fail meaninglessly.
    },
  },
});
