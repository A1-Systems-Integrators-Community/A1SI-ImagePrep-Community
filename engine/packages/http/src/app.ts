// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The Fastify app factory. The launch gate is the first hook and nothing is exempt from it: health, unknown paths and
// preflights' siblings are all refused the same way. Then the CORS answer, the security headers and the error bodies.
import type { RequestListener } from 'node:http';
import type { Socket } from 'node:net';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { HttpError } from '@imageprep/contract';
import type { Deps, RouteModule } from './deps.js';
import { FieldErrors, UnparsedBody, methodNotAllowed, notFound, serverError } from './errors.js';
import { isPreflight, refusal, type Launch } from './launch.js';
import { RouteTable } from './routes-table.js';
import { healthRoutes } from './routes/health.js';
import { accountRoutes } from './routes/account.js';

/** A JSON body larger than this (2.5 MiB) is refused. */
export const JSON_BODY_LIMIT = 2_621_440;

// The answer to a preflight, with the request headers it allows (the launch header is not one: the shell adds it as
// the request leaves).
export const CORS_ALLOW_HEADERS = [
  'accept',
  'accept-encoding',
  'authorization',
  'content-type',
  'dnt',
  'origin',
  'user-agent',
  'x-organization-id',
  'x-requested-with',
];
export const CORS_ALLOW_METHODS = ['DELETE', 'GET', 'OPTIONS', 'PATCH', 'POST', 'PUT'];
export const CORS_EXPOSE_HEADERS = ['Content-Disposition'];

export interface AppOptions {
  deps: Deps;
  launch: Launch;
  /** Extra route modules (library-api, jobs-api, ...), registered after the ones here. */
  routes?: readonly RouteModule[];
  /** Tests: the oversize body's drain caps (default 64 MiB and 10 s). */
  drain?: DrainOptions;
}

const ALLOWED_VERSION = 'v1';

/** How much of an over-limit body is read and thrown away before the connection is cut instead. */
export const DRAIN_LIMIT = 64 * 1024 * 1024;
/** And how long: a client that trickles bytes cannot hold the connection for the whole limit. */
export const DRAIN_MS = 10_000;

export interface DrainOptions {
  /** Bytes read and discarded at most (default DRAIN_LIMIT). */
  limit?: number;
  /** Milliseconds at most (default DRAIN_MS). */
  ms?: number;
}

/** Reads `request` to its end and discards it; rejects once more than `limit` bytes have come or `ms` has passed.
 *  The caller cuts the connection on a rejection. */
export function drainBody(
  request: import('node:http').IncomingMessage,
  options: DrainOptions = {},
): Promise<void> {
  const limit = options.limit ?? DRAIN_LIMIT;
  return new Promise((resolve, reject) => {
    if (request.readableEnded || request.destroyed) return resolve();
    let seen = 0;
    const timer = setTimeout(
      () => reject(new Error('body too slow to drain')),
      options.ms ?? DRAIN_MS,
    );
    const done = (fn: () => void) => () => {
      clearTimeout(timer);
      fn();
    };
    request.on('data', (chunk: Buffer) => {
      seen += chunk.length;
      if (seen > limit) done(() => reject(new Error('body too large to drain')))();
    });
    request.on('end', done(resolve));
    request.on(
      'error',
      done(() => reject(new Error('body failed'))),
    );
    request.on('close', done(resolve));
    request.resume();
  });
}

export async function createApp(options: AppOptions): Promise<FastifyInstance> {
  const { deps, launch } = options;
  const log = deps.log;
  const table = new RouteTable();
  const refused = new WeakSet<object>();
  const refuse = (reply: FastifyReply, why: string) => {
    // The reason only: never the token, the Host or the Origin that was sent.
    log(`Request refused by the launch gate: ${why}`);
    refused.add(reply);
    return reply
      .code(403)
      .header('Content-Type', 'application/json')
      .header('Cache-Control', 'no-store')
      .send(JSON.stringify({ code: 'launch_refused' }));
  };
  const facts = (request: FastifyRequest) => ({
    method: request.method,
    headers: request.headers,
    rawHeaders: request.raw.rawHeaders,
  });

  const app = Fastify({
    logger: false,
    bodyLimit: JSON_BODY_LIMIT,
    // The request line and the headers are bounded by Node's own limits (16 KiB).
    trustProxy: false,
    // A name given twice takes its last value: a route never meets a list.
    routerOptions: {
      querystringParser: (text) => Object.fromEntries(new URLSearchParams(text)),
    },
    // Fastify answers a bad URL (`/%zz`) from its router, before any hook: the gate decides first, and what passes it
    // gets a plain 404 that names nothing of the request.
    frameworkErrors: (error, request, reply) => {
      const why = refusal(launch, {
        method: request.method,
        headers: request.headers,
        rawHeaders: request.raw?.rawHeaders,
      });
      if (why !== null) return refuse(reply as unknown as FastifyReply, why);
      const e = notFound();
      return (reply as unknown as FastifyReply)
        .code(e.status)
        .type('application/json')
        .send(JSON.stringify(e.body()));
    },
    // A malformed request never reaches a hook: answer it with no body and close, naming nothing.
    clientErrorHandler: (_error, socket: Socket) => {
      if (socket.writable)
        socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      else socket.destroy();
    },
  });
  app.decorate('launch', launch);
  app.decorateRequest('principal', null);
  app.decorateRequest('org', null);

  app.addHook('onRoute', (route) => table.add(route.method, route.url));

  // ---- The gate: the first hook, before routing's handlers and body parsing ----------------------------------
  app.addHook('onRequest', async (request, reply) => {
    const why = refusal(app.launch, facts(request));
    if (why !== null) return refuse(reply, why);
    if (isPreflight(request)) {
      return reply
        .code(200)
        .headers({
          'Access-Control-Allow-Origin': request.headers.origin!,
          'Access-Control-Allow-Headers': CORS_ALLOW_HEADERS.join(', '),
          'Access-Control-Allow-Methods': CORS_ALLOW_METHODS.join(', '),
          'Access-Control-Max-Age': '86400',
          Vary: 'Origin',
          'Content-Length': '0',
        })
        .send();
    }
    return undefined;
  });

  // Content negotiation (JSON is the only renderer): a client that accepts nothing JSON can satisfy gets a 406, before
  // authentication, on a matched API route.
  app.addHook('onRequest', async (request, reply) => {
    const route = request.routeOptions?.url;
    if (!route?.startsWith('/api/') || request.method === 'OPTIONS') return undefined;
    if (acceptsJson(request.headers.accept)) return undefined;
    return reply.code(406).send({ detail: 'Could not satisfy the request Accept header.' });
  });

  app.addHook('onSend', async (request: FastifyRequest, reply: FastifyReply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('X-Frame-Options', 'DENY');
    reply.removeHeader('X-Powered-By');
    const origin = request.headers.origin;
    // The gate's own refusal carries no CORS headers: the gate answers before anything CORS does.
    if (
      !refused.has(reply) &&
      origin !== undefined &&
      app.launch.origins.has(origin) &&
      !reply.hasHeader('Access-Control-Allow-Origin')
    ) {
      reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Access-Control-Expose-Headers', CORS_EXPOSE_HEADERS.join(', '));
      reply.header('Vary', 'Origin');
    }
    return payload;
  });

  // ---- JSON only: files come in by their path ----------------------------------------------------------------
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
    const text = typeof body === 'string' ? body : body.toString('utf8');
    if (text === '') return done(null, {});
    try {
      done(null, JSON.parse(text));
    } catch {
      // Not the parser's message: it can quote the body.
      done(new HttpError(400, null, 'JSON parse error - Expecting value.'));
    }
  });

  // Any other media type: an empty body is no body, and a body is refused (415) only by a route that reads it
  // (`parse`), and parsing is lazy, so `POST /local/lock/` with any Content-Type is a 204.
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (request, body, done) => {
    const type = String(request.headers['content-type'] ?? '')
      .split(';')[0]!
      .trim();
    done(null, body.length === 0 ? undefined : new UnparsedBody(type));
  });

  // ---- Errors: the `{detail, code}` and field-error bodies ---------------------------------------------------
  app.setErrorHandler((error: Error & { code?: string; statusCode?: number }, request, reply) => {
    if (error instanceof HttpError) {
      return reply.code(error.status).headers(error.headers).send(error.body());
    }
    if (error instanceof FieldErrors) return reply.code(400).send(error.body);
    if (error.code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
      const type = String(request.headers['content-type'] ?? '')
        .split(';')[0]!
        .trim();
      return reply.code(415).send({ detail: `Unsupported media type "${type}" in request.` });
    }
    if (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      // The client is still sending: read and discard what is left (up to DRAIN_LIMIT) before answering, so the
      // answer is not lost to a reset when the connection closes. Past the limit the connection is cut.
      return drainBody(request.raw, options.drain).then(
        () => reply.code(400).send({ detail: 'The request body is too large.' }),
        () => {
          request.raw.destroy();
          return reply;
        },
      );
    }
    if (error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ detail: 'Bad request.' });
    }
    // The class only: a message can name a path.
    log(`Unhandled error in a request: ${error.name}`);
    const e = serverError();
    return reply.code(e.status).send(e.body());
  });

  app.setNotFoundHandler((request, reply) => {
    const url = request.raw.url ?? '/';
    const [path, query] = splitUrl(url);
    const allow = table.allowedMethods(path);
    if (allow.length > 0) {
      const e = methodNotAllowed(request.method, allow);
      return reply.code(e.status).headers(e.headers).send(e.body());
    }
    // Any method on a path that exists with a trailing slash is redirected to it.
    if (!path.endsWith('/') && table.allowedMethods(`${path}/`).length) {
      return reply.code(301).header('Location', `${path}/${query}`).send();
    }
    // A version other than v1 under a route that exists.
    const versioned = /^\/api\/([^/]+)\//.exec(path);
    if (versioned && versioned[1] !== ALLOWED_VERSION) {
      const asV1 = path.replace(`/api/${versioned[1]}/`, `/api/${ALLOWED_VERSION}/`);
      if (table.allowedMethods(asV1).length > 0) {
        const e = notFound('Invalid version in URL path.');
        return reply.code(e.status).send(e.body());
      }
    }
    const e = notFound();
    return reply.code(e.status).send(e.body());
  });

  // ---- Routes -----------------------------------------------------------------------------------------------
  const modules: readonly RouteModule[] = [healthRoutes, accountRoutes, ...(options.routes ?? [])];
  for (const module of modules) {
    await app.register(async (instance) => {
      await module(instance, deps);
    });
  }
  await app.ready();
  return app;
}

/** True when `Accept` is absent or lists a range JSON satisfies (a wildcard, `application` with a wildcard, or `application/json`). */
export function acceptsJson(accept: string | undefined): boolean {
  if (accept === undefined || accept.trim() === '') return true;
  return accept.split(',').some((range) => {
    const [type = '', subtype = ''] = (range.split(';')[0] ?? '').trim().toLowerCase().split('/');
    return (type === '*' || type === 'application') && (subtype === '*' || subtype === 'json');
  });
}

const splitUrl = (url: string): [string, string] => {
  const i = url.indexOf('?');
  return i < 0 ? [url, ''] : [url.slice(0, i), url.slice(i)];
};

/** The handler for Node's `checkContinue` event. Without a listener Node writes `100 Continue` itself, before the
 *  request reaches any hook; with this one the interim answer is sent only when the gate would let the request in. */
export function checkContinue(app: FastifyInstance): RequestListener {
  return (request, response) => {
    const why = refusal(app.launch, {
      method: request.method ?? '',
      headers: request.headers,
      rawHeaders: request.rawHeaders,
    });
    if (why === null) response.writeContinue();
    app.routing(request, response);
  };
}
