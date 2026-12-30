// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** `app://imageprep/`: the UI's files from one folder, each answer carrying the CSP; and the page's API calls. */
import { readFile } from 'node:fs/promises';
import { Agent } from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { ReadableStream } from 'node:stream/web';
import { contentSecurityPolicy } from './policy/csp';
import { LAUNCH_TOKEN_HEADER, MAIN_HEADER_PREFIX } from './policy/headers';
import { engineRequest, neverSent, type EngineRequest } from './sidecar/request';
import type { SidecarSession } from './sidecar/supervisor';

export const APP_SCHEME = 'app';
export const APP_ORIGIN = 'app://imageprep';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

/** The paths the page calls on its own origin; the shell forwards them to the sidecar. */
export function isApiPath(pathname: string): boolean {
  return pathname.startsWith('/api/') || pathname.startsWith('/health/');
}

const DOCUMENT_DESTINATIONS = new Set(['document', 'iframe', 'frame', 'frameset', 'fencedframe']);

/** A top-level or framed navigation: it never gets the launch token (the page's own fetches and images do). */
export function isNavigation(request: Request): boolean {
  const modes = [request.mode, request.headers.get('sec-fetch-mode')];
  const destinations = [request.destination, request.headers.get('sec-fetch-dest')];
  return (
    modes.some((mode) => mode?.toLowerCase() === 'navigate') ||
    destinations.some((destination) => DOCUMENT_DESTINATIONS.has(destination?.toLowerCase() ?? ''))
  );
}

/**
 * A navigation to an API path on the page's origin (the app's, or in dev the dev server's). Electron's protocol handler sees no mode or destination for a
 * navigation (it reads as `cors`), so the session's request filter, which knows the resource type, refuses these.
 */
export function isApiNavigation(
  url: string,
  resourceType: string,
  origin: string = APP_ORIGIN,
): boolean {
  if (resourceType !== 'mainFrame' && resourceType !== 'subFrame') return false;
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}` === origin && isApiPath(parsed.pathname);
  } catch {
    return false;
  }
}

/** Where the engine is found, now or as soon as there is one (`Supervisor`). */
export interface EngineAccess {
  readonly session: SidecarSession | null;
  /** Null once the shell has stopped the engine for good. */
  ready(): Promise<SidecarSession | null>;
}

type Send = (
  session: SidecarSession,
  request: EngineRequest & { body: Buffer | null },
) => Promise<Response>;

/** The page's requests that run at once; the rest wait their turn, rather than for a place at the engine's door. */
const line = new Agent({ keepAlive: false, maxSockets: 64 });
/** An answer of a size known to be at most this is taken whole before the page gets it, so that one cut off is asked again. */
const WHOLE_BYTES = 64 * 1024 * 1024;
/** And this much of them at a time, until the page has read them; past it they pass on as they come. */
const HELD_BYTES = 256 * 1024 * 1024;
let held = 0;

const PART_BYTES = 256 * 1024;

/** The bytes as the page asks for them; `done` once it has them all, or wants no more. */
export function inParts(whole: Buffer, done: () => void): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream<Uint8Array>(
    {
      pull(to) {
        if (at < whole.length) to.enqueue(new Uint8Array(whole.subarray(at, (at += PART_BYTES))));
        if (at < whole.length) return;
        to.close();
        done();
      },
      cancel: done,
    },
    { highWaterMark: 0 },
  );
}

const sendToEngine: Send = (session, { body, ...options }) =>
  new Promise((resolve, reject) => {
    const sent = engineRequest(session, { ...options, agent: line });
    sent.on('error', reject);
    sent.on('response', (answer) => {
      const headers = new Headers();
      for (let i = 0; i < answer.rawHeaders.length; i += 2) {
        // The connection's own, not the page's
        if (!/^(connection|keep-alive|transfer-encoding)$/i.test(answer.rawHeaders[i]))
          headers.append(answer.rawHeaders[i], answer.rawHeaders[i + 1]);
      }
      const status = answer.statusCode ?? 502;
      const size = Number(answer.headers['content-length'] ?? Infinity);
      const reply = (content: Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array> | null) =>
        resolve(new Response(content, { status, headers }));
      if (options.method === 'HEAD' || [204, 205, 304].includes(status)) {
        answer.resume();
        reply(null);
      } else if (size <= WHOLE_BYTES && held + size <= HELD_BYTES) {
        held += size;
        const free = () => (held -= size);
        buffer(answer).then(
          (whole) => reply(inParts(whole, free)),
          (error: Error) => {
            free();
            reject(error);
          },
        );
      } else reply(Readable.toWeb(answer) as ReadableStream<Uint8Array>);
    });
    sent.end(body);
  });

const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
/** A request that ends an engine each time it is asked must not end every one of them. */
const TRIES = 3;
/** The engine's own limit on a body (`JSON_BODY_LIMIT`): files go in by path. It is read whole, to be sent again if need be. */
const MAX_BODY = 2_621_440;
/** More than this page ever has waiting; past it, something in it asks for ever. */
const MAX_WAITING = 500;
let waiting = 0;

/** The request's body, or null when it is over the limit. */
async function bodyOf(request: Request): Promise<Buffer | null> {
  const parts: Uint8Array[] = [];
  let size = 0;
  if (!request.body) return Buffer.alloc(0);
  for await (const part of request.body as ReadableStream<Uint8Array>) {
    size += part.length;
    if (size > MAX_BODY) return null;
    parts.push(part);
  }
  return Buffer.concat(parts);
}

const refusal = (code: string, detail: string) =>
  Response.json({ code, detail }, { status: 503, headers: { 'Cache-Control': 'no-store' } });

async function patiently(engine: EngineAccess): Promise<SidecarSession | null | 'too_many'> {
  if (waiting >= MAX_WAITING) return 'too_many';
  waiting += 1;
  try {
    return await engine.ready();
  } finally {
    waiting -= 1;
  }
}

/**
 * Forwards an API request of the page to the engine and adds the launch token here, in the main process: the renderer
 * calls its own origin and never holds, sends or sees the token. A token or main-only header the page sent is dropped
 * first. A navigation (mode `navigate`, or a document or frame destination) gets 403.
 *
 * **The page never hears that the engine isn't there:** a request waits for it, and one that was reading when an engine
 * ended is asked again of the next. One that was writing is not, unless the engine never had it: it may have been done,
 * so the page is told in words (`engine_restarted`).
 */
export async function forwardToSidecar(
  request: Request,
  engine: EngineAccess,
  send: Send = sendToEngine,
): Promise<Response> {
  if (isNavigation(request)) return new Response('forbidden', { status: 403 });
  const { pathname, search } = new URL(request.url);
  const headers: Record<string, string> = {};
  request.headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (lower !== LAUNCH_TOKEN_HEADER.toLowerCase() && !lower.startsWith(MAIN_HEADER_PREFIX)) {
      headers[lower] = value;
    }
  });
  // Set by the transport, for its own connection and body
  for (const own of ['host', 'connection', 'content-length', 'transfer-encoding'])
    delete headers[own];
  const reads = request.method === 'GET' || request.method === 'HEAD';
  const body = reads ? null : await bodyOf(request);
  if (!reads && !body)
    return Response.json({ detail: 'The request body is too large.' }, { status: 400 });
  if (body) headers['content-length'] = String(body.length);
  const forward = { method: request.method, path: pathname + search, headers, body };
  let asked: SidecarSession | null = null;
  for (let tries = 1; ;) {
    const session = engine.session ?? (await patiently(engine));
    if (session === 'too_many') return refusal('busy', 'ImagePrep is busy. Try again in a moment.');
    if (!session) return refusal('engine_stopped', 'ImagePrep is closing.');
    try {
      return await send(session, { ...forward, signal: request.signal });
    } catch (error) {
      if (request.signal.aborted) return refusal('cancelled', 'The request was cancelled.');
      // One that never got in is asked again for as long as that engine is there: the supervisor sees to it
      if (neverSent(error) && (asked === null || asked === session)) {
        asked = session;
        await settle();
        continue;
      }
      if (tries >= TRIES || !(reads || neverSent(error)))
        return refusal(
          'engine_restarted',
          'ImagePrep had to restart part of itself while it was working on this. Check whether it was done, then try again.',
        );
    }
    // Its end is heard of a moment after its connections drop
    tries += 1;
    asked = null;
    await settle();
  }
}

/** The file a request path names inside `root`, `index.html` for an SPA route, or null for one that leaves it. */
export function resolveUiFile(root: string, pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const file = path.join(root, decoded);
  if (file !== root && !file.startsWith(root + path.sep)) return null;
  return path.extname(file) ? file : path.join(root, 'index.html');
}

export async function serveUi(url: string, root: string): Promise<Response> {
  const parsed = new URL(url);
  if (`${parsed.protocol}//${parsed.host}` !== APP_ORIGIN) {
    return new Response('forbidden', { status: 403 });
  }
  const file = resolveUiFile(root, parsed.pathname);
  if (!file) return new Response('forbidden', { status: 403 });
  let body: Uint8Array<ArrayBuffer>;
  try {
    body = new Uint8Array(await readFile(file));
  } catch {
    return new Response('not found', { status: 404 });
  }
  return new Response(body, {
    headers: {
      'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'Content-Security-Policy': contentSecurityPolicy(),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    },
  });
}
