// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The engine's HTTP app from what the shell's handshake gave the sidecar: opens and migrates the database, builds the
// services and the Fastify app. The sidecar's `composeApp` calls this and passes the queue, the migrations and the routes
// in `extras`.
import type { RequestListener } from 'node:http';
import path from 'node:path';
import {
  makeEngineConfig,
  systemClock,
  type EngineConfig,
  type JobsApi,
} from '@imageprep/contract';
import { argon2idHasher, createAuth, type PasswordHasher } from '@imageprep/auth';
import { migrate, openDatabase, type Db, type Migration } from '@imageprep/db';
import { checkContinue, createApp } from './app.js';
import type { RouteModule } from './deps.js';
import { makeLaunch } from './launch.js';

/** Structurally the sidecar's `AppConfig` (this package cannot import the sidecar). */
export interface EngineAppConfig {
  launchToken: string;
  mainToken: string;
  allowedOrigin: string;
  host: string;
  dataDir: string;
  installDir: string;
  secrets: { SECRET_KEY: string };
  /** From the sidecar: `development` only for the development test launcher. */
  env: 'development' | 'desktop';
  /** Takes the place of an engine that ended during the same run of the app. */
  resumed?: boolean;
  log: (line: string) => void;
}

export interface EngineExtras {
  /** The task queue, built over the database the app opens. */
  jobs: (db: Db, config: EngineAppConfig) => JobsApi;
  routes?: readonly RouteModule[];
  hasher?: PasswordHasher;
  gitSha?: string;
  /** Every migration, the modules' too: with a part of them a sound database reads as a newer version's. */
  migrations: readonly Migration[];
}

export const DATABASE_FILE = 'imageprep.sqlite3';

export async function createEngineApp(
  config: EngineAppConfig,
  extras: EngineExtras,
): Promise<{
  listener: RequestListener;
  checkContinue: RequestListener;
  close(): Promise<void>;
}> {
  const db = await openDatabase({ path: path.join(config.dataDir, DATABASE_FILE) });
  let hasher: PasswordHasher | undefined;
  try {
    migrate(db, extras.migrations);
    const engine: EngineConfig = makeEngineConfig({
      env: config.env,
      dataDir: config.dataDir,
      installDir: config.installDir,
      secrets: { secretKey: config.secrets.SECRET_KEY },
      secretsInFile: false,
      gitSha: extras.gitSha ?? 'unknown',
    });
    hasher = extras.hasher ?? argon2idHasher();
    const auth = createAuth({
      db,
      hasher,
      clock: systemClock,
      secretsInFile: engine.secretsInFile,
    });
    // A desktop start: whatever the last run left signed in is signed out. Not when this engine takes the place of one
    // that ended during the same run: the person is still there. (A lock the last one didn't finish is sent again by the page.)
    if (!config.resumed) await auth.endAllSessions();
    const app = await createApp({
      deps: {
        db,
        auth,
        jobs: extras.jobs(db, config),
        clock: systemClock,
        config: engine,
        log: config.log,
      },
      launch: makeLaunch({
        token: config.launchToken,
        mainToken: config.mainToken,
        hosts: [config.host],
        origins: [config.allowedOrigin],
      }),
      routes: extras.routes,
    });
    return {
      listener: (request, response) => app.routing(request, response),
      checkContinue: checkContinue(app),
      close: async () => {
        await app.close();
        await hasher?.close?.();
        await db.destroy();
      },
    };
  } catch (error) {
    await hasher?.close?.();
    await db.destroy();
    throw error;
  }
}
