// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** What the tests of the local sign-in share: an answer, a refusal and a clean session store. */
import { AxiosError, type AxiosResponse } from 'axios';
import { useAuthStore } from '@/store/auth';
import { useSessionStore } from '@/store/session';
import { clearSessionToken } from '@/utils/sessionToken';

export function answer<T>(data: T) {
  return { data } as AxiosResponse<T>;
}

export function refusal(status: number, data: unknown) {
  return new AxiosError('refused', 'ERR', undefined, null, { status, data } as AxiosResponse);
}

export const STATUS = {
  exists: true,
  password_protected: true,
  retry_after: 0,
  secrets_in_file: false,
};

export function session(token = 'fixture-one', idle_minutes: number | null = 15) {
  return { token, expires_at: '2026-12-08T12:00:00Z', idle_minutes };
}

export function resetSession() {
  clearSessionToken();
  useAuthStore.getState().reset();
  useSessionStore.setState({
    phase: 'loading',
    passwordProtected: false,
    secretsInFile: false,
    retryAfter: 0,
    idleMinutes: null,
  });
}
