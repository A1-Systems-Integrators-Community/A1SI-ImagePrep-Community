// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** The local account's endpoints (`/api/v1/local/`). */
import apiClient from './client';

export interface LocalStatus {
  exists: boolean;
  password_protected: boolean;
  retry_after: number;
  /** The computer has no keychain: the app's keys are in a file. */
  secrets_in_file: boolean;
}

export interface LocalSessionData {
  token: string;
  expires_at: string;
  /** Null without a password: such a session doesn't lock itself. */
  idle_minutes: number | null;
}

export interface LocalSettings {
  password_protected: boolean;
  idle_minutes: number;
}

export function getLocalStatus() {
  return apiClient.get<LocalStatus>('/local/status/');
}

export function setupAccount(body: {
  password_protected: boolean;
  password?: string;
  name?: string;
}) {
  return apiClient.post<{ session: LocalSessionData; recovery_code: string | null }>(
    '/local/setup/',
    body,
  );
}

/** `password` is left out for an account without one. */
export function unlockAccount(password?: string) {
  return apiClient.post<{ session: LocalSessionData }>(
    '/local/unlock/',
    password === undefined ? {} : { password },
  );
}

export function recoverAccount(body: { recovery_code: string; new_password: string }) {
  return apiClient.post<{ session: LocalSessionData; recovery_code: string }>(
    '/local/recover/',
    body,
  );
}

/**
 * Ends every session. The token is given: the page has forgotten it by the time this leaves. A 401 only means that there
 * was none left, so nothing is retried.
 */
export function lockAccount(token: string) {
  return apiClient.post('/local/lock/', null, { _retry: true, _token: token } as object);
}

/** The app saw real input: move the idle timeout. */
export function reportActivity() {
  return apiClient.post('/local/activity/');
}

/** `new_password` null removes the password. A recovery code comes back only when there was none. */
export function changePassword(body: { current_password?: string; new_password: string | null }) {
  return apiClient.post<{ password_protected: boolean; recovery_code: string | null }>(
    '/local/password/',
    body,
  );
}

export function newRecoveryCode(current_password: string) {
  return apiClient.post<{ recovery_code: string }>('/local/recovery-code/', { current_password });
}

export function getLocalSettings() {
  return apiClient.get<LocalSettings>('/local/settings/');
}

export function saveLocalSettings(body: { current_password?: string; idle_minutes: number }) {
  return apiClient.post<LocalSettings>('/local/settings/', body);
}
