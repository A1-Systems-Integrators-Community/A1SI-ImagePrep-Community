// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// @imageprep/auth: the package's only public surface.
export { createAuth, slugify, delaySeconds } from './service.js';
export type { Auth, AuthDeps, Principal, Profile, Membership, SessionPayload } from './service.js';
export {
  SESSION_LIFETIME_MS,
  IDLE_MINUTES_MIN,
  IDLE_MINUTES_MAX,
  BACKOFF_FROM,
  BACKOFF_BASE,
  BACKOFF_MAX,
  DEFAULT_NAME,
} from './service.js';
export { argon2idHasher, RFC9106_LOW_MEMORY, unusablePassword } from './hasher.js';
export type { PasswordHasher, Argon2Params, HasherOptions } from './hasher.js';
export {
  passwordProblems,
  newRecoveryCode,
  normalizeRecoveryCode,
  tokenDigest,
  newSessionToken,
  PASSWORD_MAX_LENGTH,
} from './secrets.js';
