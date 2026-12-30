// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { identity } from '../desktop/tools/modules.mjs';
import { limit } from '../engine/test/machine.mjs';

// The desktop app answers the page's API calls itself, in development too. Only the test launcher's engine, which has a
// port, is asked through this server (`make frontend` beside `make backend`, and the E2E stack).
const API = process.env.VITE_API_PROXY_TARGET;

// What the page calls the app, and which version it says it is: the shell's own, which builds the page into the app.
const shell = JSON.parse(
  readFileSync(new URL('../desktop/package.json', import.meta.url), 'utf8'),
) as { version: string };

export default defineConfig({
  plugins: [react()],
  // index.html has the name as %APP_NAME%
  define: {
    'import.meta.env.APP_NAME': JSON.stringify(identity().name),
    'import.meta.env.APP_VERSION': JSON.stringify(shell.version),
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    globals: true,
    // The default 5s timeout flakes when the full suite runs alongside the
    // dev servers: MUI component renders that take <1s in isolation
    // stretch past 5s under CPU contention (different tests each run, all timeouts).
    testTimeout: limit(20_000),
    provide: { findWithin: limit(3_000) }, // src/test-setup.ts
    hookTimeout: limit(20_000),
    // Says which tests did not run on this computer, and why
    globalSetup: ['../engine/test/not-run.mjs'],
    coverage: {
      provider: 'v8',
      reporter: ['text'],
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/__tests__/**', 'src/test-setup.ts', 'src/types/**', 'src/**/*.d.ts'],
      // Enforced by `make test-frontend`. Raise them when coverage rises; never lower them.
      thresholds: {
        statements: 90,
        branches: 84,
        functions: 90,
        lines: 92,
      },
    },
  },
  build: {
    // Vite 8 bundles with Rolldown: `rollupOptions` became `rolldownOptions`, and the object form of
    // `manualChunks` became `codeSplitting` groups. React (and its scheduler) and MUI each get a
    // chunk of their own.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'vendor',
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 20,
            },
            { name: 'mui', test: /node_modules[\\/]@mui[\\/]/, priority: 10 },
          ],
        },
      },
    },
  },
  server: {
    // On loopback only. 3004 is the E2E stack's and `make frontend`'s, the one origin the test launcher's engine accepts
    // (`DEV_ORIGIN`); `make desktop-dev` passes 3005 (`desktop/src/dev/dev-config.ts`). A taken port is an error, not a
    // move to the next.
    port: 3004,
    host: '127.0.0.1',
    strictPort: true,
    // The proxy never adds the launch token: it forwards the one E2E sent. changeOrigin makes Host the engine's own name,
    // the exact value its launch gate accepts.
    proxy: API
      ? {
          '/api/': { target: API, changeOrigin: true },
          '/health/': { target: API, changeOrigin: true },
        }
      : undefined,
  },
});
