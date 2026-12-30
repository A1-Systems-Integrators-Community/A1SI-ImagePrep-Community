// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The request schemas of the local account and user/me: the bodies the engine reads with zod.
import { z } from 'zod';
import { coerceBool, coerceChar, coerceInt } from './coerce.js';

/** The longest password or recovery code read: longer than the password policy allows, so an over-long password gets
 *  the policy's own answer. */
export const SECRET_MAX = 1024;
export const IDLE_MINUTES_MIN = 1;
export const IDLE_MINUTES_MAX = 240;

// A character field that keeps whitespace. `blank` is whether '' is allowed.
const secret = (blank: boolean) => coerceChar({ max: SECRET_MAX, blank, trim: false });

export const SetupRequest = z.object({
  password_protected: coerceBool(),
  password: secret(true).default(''),
  name: coerceChar({ max: 100, blank: true }).default(''),
});

export const UnlockRequest = z.object({ password: secret(true).default('') });

export const RecoverRequest = z.object({
  recovery_code: secret(false),
  new_password: secret(false),
});

export const PasswordRequest = z.object({
  current_password: secret(true).default(''),
  new_password: secret(true).nullable(),
});

export const CurrentPasswordRequest = z.object({ current_password: secret(true).default('') });

export const SettingsRequest = CurrentPasswordRequest.extend({
  idle_minutes: coerceInt({ min: IDLE_MINUTES_MIN, max: IDLE_MINUTES_MAX }),
});

/** `PATCH user/me/`. */
export const UserProfilePatch = z.object({
  first_name: coerceChar({ max: 150, blank: true }).optional(),
  last_name: coerceChar({ max: 150, blank: true }).optional(),
});
