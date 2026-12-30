// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// @imageprep/http: the package's only public surface.
export {
  createApp,
  checkContinue,
  drainBody,
  DRAIN_LIMIT,
  DRAIN_MS,
  JSON_BODY_LIMIT,
  CORS_ALLOW_HEADERS,
  CORS_ALLOW_METHODS,
} from './app.js';
export type { AppOptions, DrainOptions } from './app.js';
export type { Deps, RouteModule, ActiveOrg } from './deps.js';
export { requireSession, requireOrg, requireMain } from './guards.js';
export {
  makeLaunch,
  refusal,
  isPreflight,
  mainTokenOk,
  sameSecret,
  LAUNCH_HEADER,
  MAIN_HEADER,
  MIN_TOKEN_CHARS,
} from './launch.js';
export type { Launch, LaunchInput, RequestFacts } from './launch.js';
export {
  FieldErrors,
  jsonBody,
  fieldErrors,
  notFound,
  notAuthenticated,
  permissionDenied,
  methodNotAllowed,
  serverError,
} from './errors.js';
export { parse } from './routes/account.js';
// For the development engine alone: it hands them to the app as its own (`sidecar/src/dev/main.ts`).
export { devRoutes } from './routes/dev.js';
export { createEngineApp, DATABASE_FILE } from './engine.js';
export type { EngineAppConfig, EngineExtras } from './engine.js';
