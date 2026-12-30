// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The API over REST, from Node, through the frontend's origin like the app: the launch token on every request, and
 * the local account's session. Global setup leaves an account without a password, so a session is one POST away.
 */
import { LAUNCH_HEADER, launchToken, takesLaunchToken } from './launch';
import { STACK } from './stack';

export function apiUrl(path: string): string {
  return `${STACK.frontendUrl}${path}`;
}

/** `fetch` with the launch token; refuses any URL the token mustn't go to. Redirects are not followed. */
export async function launchFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (!takesLaunchToken(url)) throw new Error(`[api] Not an API URL of the stack: ${new URL(url).pathname}`);
  const headers = new Headers(init.headers);
  headers.set(LAUNCH_HEADER, launchToken());
  return fetch(url, { redirect: 'error', ...init, headers });
}

/** A `/api/v1/local/` request, with a session token when given one. */
export async function localRequest(
  endpoint: string,
  body?: unknown,
  session?: string,
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  const res = await launchFetch(apiUrl(`/api/v1/local/${endpoint}`), {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(session ? { Authorization: `Bearer ${session}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> | null };
}

let session: string | null = null;

/** The account has changed under us (auth.spec): the next request signs in afresh. */
export function forgetSession(): void {
  session = null;
}

async function unlock(): Promise<string> {
  const { status, body } = await localRequest('unlock/', {});
  const token = (body?.session as { token?: string } | undefined)?.token;
  if (status !== 200 || !token) {
    throw new Error(`[api] Unlock failed (${status} ${String(body?.code)}): global setup makes an account without a password`);
  }
  return token;
}

/** A signed-in request for `path` (`/api/v1/...`), signing in again if the session has ended. */
export async function authFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const send = async () => {
    session ??= await unlock();
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${session}`);
    return launchFetch(apiUrl(path), { ...init, headers });
  };
  const first = await send();
  if (first.status !== 401) return first;
  forgetSession();
  return send();
}
