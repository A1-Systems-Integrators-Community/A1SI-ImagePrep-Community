// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The development and test launcher: a start without the shell, on a loopback port a browser's tests can reach, with the
 * launch token of a file and random secrets. **The app that ships does not hold it**: only `dist/sidecar-dev.mjs` is
 * built from `dev/main.ts`, and the packaging leaves that file out and looks for its text.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { devRoutes, type RouteModule } from '@imageprep/http';
import type { AppConfig } from '../app.js';
import { HandshakeError, isToken, type Handshake, type Secrets } from '../handshake.js';
import type { Launcher } from '../run.js';

export const DEV_ORIGIN = 'http://localhost:3004';

/** What the development engine answers beside the app's own routes: nothing when a shell started it. */
export const developmentRoutes = (env: AppConfig['env']): readonly RouteModule[] =>
  env === 'development' ? [devRoutes] : [];

/**
 * The launcher's main token, which its tests work out the same way (`e2e/helpers/launch.ts`): the path routes are the
 * only way in for a file. No other start uses it: a shell's comes on stdin, random for every launch.
 */
export const developmentMainToken = (launchToken: string): string =>
  createHmac('sha256', launchToken).update('imageprep development main token').digest('base64url');

/** The E2E stack's fixed token from a file, random secrets. */
function handshake(env: NodeJS.ProcessEnv, dataDir: string): Handshake {
  let token = '';
  try {
    token = readFileSync(env.IMAGEPREP_LAUNCH_TOKEN_FILE ?? '', 'utf8').trim();
  } catch {
    // reported below
  }
  if (!isToken(token)) throw new HandshakeError('the launch token file is missing or malformed');
  const secrets: Secrets = { SECRET_KEY: randomBytes(48).toString('base64url') };
  return {
    launchToken: token,
    mainToken: developmentMainToken(token),
    allowedOrigin: DEV_ORIGIN,
    // one data folder is all the profiles there are here
    installDir: path.join(dataDir, 'shared'),
    secrets,
    resumed: false,
  };
}

export const developmentLauncher: Launcher = {
  option: '--dev-test-port',
  // No environment variable turns the launcher on; the process must already be a development one.
  allowed: (env) => env.IMAGEPREP_ENV === 'development',
  handshake,
};
