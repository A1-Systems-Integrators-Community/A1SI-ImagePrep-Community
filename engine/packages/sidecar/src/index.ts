// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// @imageprep/sidecar: the package's only public surface.
export type { AppConfig, AppFactory, EngineApp } from './app.js';
export { EXIT, type ExitCode } from './exit.js';
export {
  HANDSHAKE_MAX_BYTES,
  parseHandshake,
  parseSecrets,
  type Handshake,
  type Secrets,
} from './handshake.js';
export { run, parseArgs, type RunDeps } from './run.js';
export { restoreMode } from './restore-mode.js';
export { BackupRequired, startExitCode } from './start-check.js';
export { BACKUP_CHECK_MS, composeApp, createWorkerRunIn, workerTempRoot } from './compose.js';
