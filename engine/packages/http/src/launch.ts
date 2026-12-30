// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The launch gate's state and its decision: this launch's token, and the exact `Host` and
// `Origin` values it answers. In memory only: never logged, never in an environment variable, never in a child.
import { createHash, timingSafeEqual } from 'node:crypto';

export const LAUNCH_HEADER = 'x-imageprep-launch-token';
export const MAIN_HEADER = 'x-imageprep-main-token';
export const MIN_TOKEN_CHARS = 32;

export interface Launch {
  hosts: ReadonlySet<string>;
  origins: ReadonlySet<string>;
  token: string;
  /** The shell's main process's own token, for the routes that take a path on the user's disk; the development
   *  launcher's is worked out from its launch token, so there the launch token is as strong as this one. */
  mainToken: string;
}

export interface LaunchInput {
  token: string;
  hosts: Iterable<string>;
  origins: Iterable<string>;
  mainToken?: string;
}

/** Throws for a weak gate: a short or non-ASCII token, no host, or the origin `null`. */
export function makeLaunch(input: LaunchInput): Launch {
  const hosts = new Set(input.hosts);
  const origins = new Set(input.origins);
  // eslint-disable-next-line no-control-regex
  if (input.token.length < MIN_TOKEN_CHARS || !/^[\x00-\x7f]*$/.test(input.token)) {
    throw new Error(`the launch token must be at least ${MIN_TOKEN_CHARS} ASCII characters`);
  }
  if (hosts.size === 0 || origins.has('null')) {
    throw new Error('the launch gate needs hosts, and never allows the origin null');
  }
  const launch = { hosts, origins } as unknown as Launch;
  // Not enumerable: a stray `JSON.stringify`, `console.log` or error report of this object cannot carry a token.
  Object.defineProperties(launch, {
    token: { value: input.token, enumerable: false },
    mainToken: { value: input.mainToken ?? '', enumerable: false },
  });
  return launch;
}

/** Both digests are 32 bytes, so the comparison takes the same time whatever the lengths. */
export function sameSecret(sent: string, expected: string): boolean {
  const a = createHash('sha256').update(sent, 'latin1').digest();
  const b = createHash('sha256').update(expected, 'latin1').digest();
  return timingSafeEqual(a, b) && sent.length === expected.length;
}

export interface RequestFacts {
  method: string;
  /** Node's lower-cased header names; a duplicated header arrives as the value Node kept. */
  headers: Readonly<Record<string, string | string[] | undefined>>;
  /** Node's `rawHeaders` (name, value, name, value ...): Node keeps the first Host or Origin and drops the rest, so a
   *  duplicate is only visible here. */
  rawHeaders?: readonly string[];
}

const SINGLE = new Set(['host', 'origin', LAUNCH_HEADER, MAIN_HEADER]);

/** Whether a header the gate reads was sent more than once: such a request is refused, whatever the values. */
export function hasDuplicateGateHeader(rawHeaders: readonly string[] | undefined): boolean {
  if (!rawHeaders) return false;
  const seen = new Set<string>();
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i]!.toLowerCase();
    if (!SINGLE.has(name)) continue;
    if (seen.has(name)) return true;
    seen.add(name);
  }
  return false;
}

const one = (value: string | string[] | undefined): string | undefined =>
  Array.isArray(value) ? value[0] : value;

/** Why this request is refused, or null when it may pass. The reason names no value the client sent.
 *
 *  The `Host` header as sent must be one of the launch's exactly, and an `Origin`, when there is one, too (`null` is
 *  never one). A CORS preflight from an allowed origin passes without the token: a browser's preflight cannot carry
 *  it, and the CORS answer is sent before any route. Everything else needs the token in `X-ImagePrep-Launch-Token`;
 *  a token in the query string or a cookie is not read. */
export function refusal(launch: Launch | null, request: RequestFacts): string | null {
  if (launch === null) return 'unconfigured';
  if (hasDuplicateGateHeader(request.rawHeaders)) return 'header';
  const host = one(request.headers.host);
  if (host === undefined || !launch.hosts.has(host)) return 'host';
  const origin = one(request.headers.origin);
  if (origin !== undefined && !launch.origins.has(origin)) return 'origin';
  if (isPreflight(request)) return null;
  const sent = one(request.headers[LAUNCH_HEADER]);
  if (!sent) return 'token_missing';
  return sameSecret(sent, launch.token) ? null : 'token_wrong';
}

/** An `OPTIONS` request from an allowed origin that asks which method it may use. (Only meaningful after `refusal`
 *  has checked the origin.) */
export function isPreflight(request: RequestFacts): boolean {
  return (
    request.method === 'OPTIONS' &&
    one(request.headers.origin) !== undefined &&
    request.headers['access-control-request-method'] !== undefined
  );
}

/** Whether the request carries the main process's own token. False while no main token was given. */
export function mainTokenOk(launch: Launch | null, request: RequestFacts): boolean {
  if (launch === null || !launch.mainToken) return false;
  const sent = one(request.headers[MAIN_HEADER]);
  return Boolean(sent) && sameSecret(sent!, launch.mainToken);
}
