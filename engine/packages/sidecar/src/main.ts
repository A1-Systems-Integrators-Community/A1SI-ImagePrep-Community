// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The sidecar's entry (the one file esbuild bundles; tools/build.mjs). Everything with logic is in cli.ts and run.ts.
// The app is the composition of `@imageprep/http`'s engine factory and the packages that have landed (compose.ts).
import { main } from './cli.js';
import { composeApp } from './compose.js';

await main(process, composeApp);
