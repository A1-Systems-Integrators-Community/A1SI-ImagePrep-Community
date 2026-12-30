// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { isAxiosError } from 'axios';

export interface LocalFailure {
  /** The API's `code`, if it named one: what screens branch on. */
  code?: string;
  message: string;
  /** Seconds to wait (429 `too_many_attempts`). */
  retryAfter?: number;
}

const MESSAGES: Record<string, string> = {
  wrong_password: 'That password isn’t right.',
  wrong_recovery_code: 'That recovery code isn’t right.',
  password_required: 'Enter your password.',
  not_protected: 'This account has no password.',
  account_exists: 'ImagePrep is already set up.',
  no_account: 'ImagePrep isn’t set up yet.',
  session_expired: 'Your session has ended. Unlock again.',
  too_many_attempts: 'Too many attempts. Wait, then try again.',
};

/** A refused `/local/` request in the user's words. */
export function localFailure(err: unknown): LocalFailure {
  const fallback = { message: 'That didn’t work. Try again.' };
  if (!isAxiosError(err) || !err.response) return fallback;
  const data: unknown = err.response.data;
  if (!data || typeof data !== 'object') return fallback;
  const body = data as Record<string, unknown>;
  const code = typeof body.code === 'string' ? body.code : undefined;
  const retryAfter = typeof body.retry_after === 'number' ? body.retry_after : undefined;
  // The password rules are the API's own words (`errors`, joined in `detail`).
  if (code === 'weak_password' && typeof body.detail === 'string') {
    return { code, message: body.detail };
  }
  if (code && MESSAGES[code]) return { code, message: MESSAGES[code], retryAfter };
  if (typeof body.detail === 'string') return { code, message: body.detail, retryAfter };
  // A malformed body gets field errors.
  const first = Object.values(body).flat()[0];
  return typeof first === 'string' ? { message: first } : fallback;
}
