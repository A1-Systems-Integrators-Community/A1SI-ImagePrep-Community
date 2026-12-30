// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The seam between the sidecar's process work (handshake, bind, lock, shutdown) and the HTTP app. `main.ts` names the
 * one factory, `composeApp` (`compose.ts`).
 */
import type { RequestListener } from 'node:http';
import type { Secrets } from './handshake.js';

/** What a start may wait for, in the order it happens (`STARTING {"step": ...}` on stdout). */
export type StartStep = 'opening' | 'waiting' | 'checking' | 'backing_up' | 'upgrading';

export interface AppConfig {
  launchToken: string;
  /** For the routes that take a filesystem path: the shell's main process only. */
  mainToken: string;
  allowedOrigin: string;
  /** The only `Host` the gate accepts: `localhost` on the shell's socket, `127.0.0.1:<port>` for the test launcher. */
  host: string;
  dataDir: string;
  /** The folder that all profiles of this install share; made (0700) when there is a module. */
  installDir: string;
  secrets: Secrets;
  /** `development` only for the development engine's launcher (`dev/launcher.ts`); every other start is `desktop`. */
  env: 'development' | 'desktop';
  /** This engine takes the place of one that ended during the same run of the app: who is signed in stays so. */
  resumed?: boolean;
  /** Told what a start is doing, before anything that may take long. */
  onStep?: (step: StartStep) => void;
  log: (line: string) => void;
}

export interface EngineApp {
  listener: RequestListener;
  /** For `Expect: 100-continue`: Node answers it before the listener unless this is set (the gate must come first). */
  checkContinue?: RequestListener;
  close(): Promise<void>;
}

export type AppFactory = (config: AppConfig) => Promise<EngineApp> | EngineApp;
