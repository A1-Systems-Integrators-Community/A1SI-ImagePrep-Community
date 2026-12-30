// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import axios, { type InternalAxiosRequestConfig } from 'axios';
import { useAuthStore } from '@/store/auth';
import { relativizeApiLinks } from '@/utils/localLinks';
import { getSessionToken } from '@/utils/sessionToken';

/**
 * The app never sends or knows the launch token: the desktop shell (or E2E) adds it to the request
 * on its way out, and the API answers 403 `launch_refused` without it.
 */
const apiClient = axios.create({
  baseURL: '/api/v1',
  headers: {
    'Content-Type': 'application/json',
  },
});

/** What the session store does about the API's two sign-in refusals (`store/session.ts`). */
export interface SessionHooks {
  /** The session ended. True when a new one is in place, so the request can be sent again. */
  expired: () => Promise<boolean>;
  /** The launch gate refused the request: this page isn't running in the desktop app. */
  refused: () => void;
}

let hooks: SessionHooks | null = null;

export function setSessionHooks(next: SessionHooks | null): void {
  hooks = next;
}

/** For a call that does not go through this client (the shell's downloads): true when a new session is in place. */
export function renewSession(): Promise<boolean> {
  return hooks?.expired() ?? Promise.resolve(false);
}

type RetryConfig = InternalAxiosRequestConfig & { _retry?: boolean; _token?: string };

apiClient.interceptors.request.use((config) => {
  // A lock brings the token it ends: the page has forgotten it by then
  const token = (config as RetryConfig)._token ?? getSessionToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  const { orgId } = useAuthStore.getState();
  if (orgId) {
    config.headers['X-Organization-Id'] = orgId;
  }
  return config;
});

/** The error body's `code`, also when axios handed the body over as a Blob (a ZIP download). */
async function errorCode(data: unknown): Promise<unknown> {
  let body = data;
  if (data instanceof Blob) {
    try {
      body = JSON.parse(await data.text());
    } catch {
      return undefined;
    }
  }
  return body && typeof body === 'object' && 'code' in body ? body.code : undefined;
}

apiClient.interceptors.response.use(
  (response) => {
    response.data = relativizeApiLinks(response.data);
    return response;
  },
  async (error) => {
    const status: unknown = error.response?.status;
    const config = error.config as RetryConfig | undefined;

    if (status === 403 && (await errorCode(error.response.data)) === 'launch_refused') {
      hooks?.refused();
    }

    // The only 401 the API gives is `session_expired`.
    if (status === 401 && config && !config._retry && hooks) {
      const sent = config.headers.Authorization;
      const current = getSessionToken();
      if (sent && current) {
        config._retry = true;
        // A request that left with an earlier token just goes again with the current one.
        if (sent !== `Bearer ${current}` || (await hooks.expired())) {
          return apiClient(config);
        }
      }
    }
    return Promise.reject(error);
  },
);

export default apiClient;
