// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The dev launch token (`.dev/launch-token`, written by `make`), added to API requests as the desktop shell adds
 * it: only to the stack's own `/api/` and `/health/` on this machine, never to a navigation, storage or any other
 * host. It is never printed, never put in a URL and never in an assertion's value. Don't hand it to a Playwright
 * request API (`route.fetch`, `page.request`): their errors are recorded with the request's headers.
 */
import type { BrowserContext, Request, Route } from '@playwright/test';
import { createHmac } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STACK } from './stack';

export const LAUNCH_HEADER = 'X-ImagePrep-Launch-Token';
export const MAIN_HEADER = 'X-ImagePrep-Main-Token';

const TOKEN_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.dev', 'launch-token');

let cached: string | null = null;

/** Read on first use, so `playwright test --list` needs no token. */
export function launchToken(): string {
  if (cached) return cached;
  let value = '';
  try {
    value = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  } catch {
    // reported below
  }
  if (!value) throw new Error(`[launch] No dev launch token at ${TOKEN_FILE}. Run \`make desktop-token\`.`);
  cached = value;
  return value;
}

/**
 * The development launcher's main token (`engine/packages/sidecar/src/dev/launcher.ts`, `developmentMainToken`): for the routes
 * that take a path, which only the shell's main process calls. Kept from the page as the launch token is.
 */
export function mainToken(): string {
  return createHmac('sha256', launchToken()).update('imageprep development main token').digest('base64url');
}

/** True for a URL the launch token goes to. Callers have already limited the stack to this machine (stack.ts). */
export function takesLaunchToken(url: URL | string): boolean {
  const { origin, pathname } = typeof url === 'string' ? new URL(url) : url;
  const ours = origin === new URL(STACK.frontendUrl).origin || origin === new URL(STACK.backendUrl).origin;
  return ours && (pathname.startsWith('/api/') || pathname.startsWith('/health/'));
}

/** Remove the token from text on its way into a report. */
function scrub(text: string): string {
  return cached ? text.split(cached).join('[launch token]') : text;
}

function withToken(request: Request): Record<string, string> {
  return { ...request.headers(), [LAUNCH_HEADER.toLowerCase()]: launchToken() };
}

/** Add the token to a context's API requests. A spec's own `page.route` runs first: it must `route.fallback()`. */
export async function addLaunchToken(context: BrowserContext): Promise<void> {
  await context.route(takesLaunchToken, async (route) => {
    const request = route.request();
    // Like the shell: a navigation is not the app calling its backend.
    if (request.isNavigationRequest()) return route.continue();
    try {
      await route.continue({ headers: withToken(request) });
    } catch (err) {
      // The page closed with the request in flight, or something real: either way without the header's value.
      const message = scrub(String(err));
      if (!/closed/i.test(message)) throw new Error(message);
    }
  });
}

/**
 * The API's real answer to a request a spec's own route holds, ready for `route.fulfill`.
 *
 * Not `route.fetch()`: Playwright records that as a step, and a failed one writes its request headers, the token
 * included, into `results.json` and the HTML report. Node's `fetch` is recorded nowhere.
 */
export async function fetchRoute(
  route: Route,
): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
  const request = route.request();
  const headers = withToken(request);
  delete headers['accept-encoding'];
  const post = request.postDataBuffer();
  const res = await fetch(request.url(), {
    method: request.method(),
    headers,
    body: post ? new Uint8Array(post) : undefined,
    redirect: 'error',
  });
  const answered = Object.fromEntries(res.headers);
  // The body arrives decoded and whole.
  delete answered['content-encoding'];
  delete answered['content-length'];
  delete answered['transfer-encoding'];
  return { status: res.status, headers: answered, body: Buffer.from(await res.arrayBuffer()) };
}
