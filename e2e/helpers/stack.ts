// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The app the suite runs against (stack/start.mjs). `FRONTEND_URL` and `BACKEND_URL` override the URLs.
 *
 * Global setup resets the local account and every API request carries the launch token, so every URL must be this
 * machine's (localhost or 127.0.0.1): the suite refuses to start against any other host.
 *
 * The suite talks to the API through the frontend's origin, like the app (the Vite proxy forwards the launch token);
 * `backendUrl` is only for the tests that prove the API refuses a direct request without it.
 */

export interface Stack {
  name: 'dev';
  frontendUrl: string;
  backendUrl: string;
}

const DEV: Stack = {
  name: 'dev',
  frontendUrl: 'http://localhost:3004',
  // The engine's port (e2e/engine/stack.mjs PORTS). Its gate answers only the `Host` 127.0.0.1:<port>, so a direct
  // request names that.
  backendUrl: 'http://127.0.0.1:8013',
};

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1']);

function localUrl(name: string, value: string): string {
  let host: string;
  try {
    host = new URL(value).hostname;
  } catch {
    throw new Error(`[stack] ${name} is not a URL: ${JSON.stringify(value)}`);
  }
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`[stack] ${name} must be on this machine (localhost or 127.0.0.1), not ${host}`);
  }
  return value.replace(/\/+$/, '');
}

export function resolveStack(env: NodeJS.ProcessEnv = process.env): Stack {
  return {
    ...DEV,
    frontendUrl: localUrl('FRONTEND_URL', env.FRONTEND_URL || DEV.frontendUrl),
    backendUrl: localUrl('BACKEND_URL', env.BACKEND_URL || DEV.backendUrl),
  };
}

export const STACK: Stack = resolveStack();
