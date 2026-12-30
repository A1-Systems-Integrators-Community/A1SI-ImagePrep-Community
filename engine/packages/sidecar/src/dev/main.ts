// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The development engine's entry (`dist/sidecar-dev.mjs`): the shipped one's app, with the test launcher and its
// account reset route. `make backend`, the E2E stack, the proofs, the testkit and the speed test start it; no package has it.
import { fdStdio, main } from '../cli.js';
import { composeApp } from '../compose.js';
import { developmentLauncher, developmentRoutes } from './launcher.js';

await main(
  process,
  (config) => composeApp(config, { routes: developmentRoutes(config.env) }),
  fdStdio,
  console,
  developmentLauncher,
);
