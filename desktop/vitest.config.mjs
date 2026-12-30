// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { defineConfig } from 'vitest/config';
import { limit } from '../engine/test/machine.mjs';

export default defineConfig({
  test: {
    include: ['test/unit/**/*.test.ts'],
    environment: 'node',
    // Says which tests did not run on this computer, and why
    globalSetup: ['../engine/test/not-run.mjs'],
    // The supervisor tests start real processes (the stub sidecar).
    testTimeout: limit(20_000),
    hookTimeout: limit(10_000),
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // Electron glue: it needs a running Electron, which `npm run smoke` exercises.
      exclude: [
        'src/main.ts',
        'src/shell.ts',
        'src/static-window.ts',
        'src/terms-window.ts',
        'src/profiles-window.ts',
        'src/preload.ts',
        'src/bridge/register.ts',
        // Written by tools/modules.mjs: an import and an export, and the identity
        'src/modules.generated.ts',
        'src/identity.generated.ts',
      ],
      thresholds: { statements: 90, branches: 85, functions: 90, lines: 90 },
    },
  },
});
