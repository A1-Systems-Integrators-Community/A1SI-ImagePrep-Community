// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The contract fuzz (conformance criterion 1): seeded random requests over every operation of the frozen OpenAPI. No
// answer may be a 5xx or a dropped connection, and every refusal (4xx) is JSON in the API's envelope: `{detail, code?,
// ...}`, `{code}` from the gate, or field errors (`{field: [messages]}`). A small generator of its own, not a library:
// the seed makes a run repeatable, and a violation prints the request that made it.
import type { ApiClient, ApiResponse, Auth, RequestOptions } from './client.js';
import type { Json } from './json.js';

// -- the random source -----------------------------------------------------------------------------------------------

export class Rng {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0;
  }
  /** mulberry32: 0 <= n < 1. */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(n: number): number {
    return Math.floor(this.next() * n);
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
  pick<T>(items: readonly T[]): T {
    return items[this.int(items.length)]!;
  }
}

// -- the operations ------------------------------------------------------------------------------------------------

export interface Schema {
  type?: string;
  format?: string;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  items?: Schema;
  properties?: Record<string, Schema>;
  allOf?: Schema[];
  oneOf?: Schema[];
  $ref?: string;
}

export interface Operation {
  method: string;
  /** With `{name}` placeholders, as the OpenAPI writes it. */
  path: string;
  query: string[];
  body: Record<string, Schema>;
}

interface OpenApi {
  paths: Record<string, Record<string, unknown>>;
  components?: { schemas?: Record<string, Schema> };
}

const text: Schema = { type: 'string' };
const int: Schema = { type: 'integer' };
const bool: Schema = { type: 'boolean' };
const ids: Schema = { type: 'array', items: { type: 'string', format: 'uuid' } };

/** `transfer` of the main process's import and export routes: the operation's id. */
const OPERATION: Schema = {
  type: 'object',
  properties: { id: { type: 'string', format: 'uuid' } },
};

/** The bodies the OpenAPI does not type (hand-written routes): their field names. */
export const UNTYPED_BODIES: Readonly<Record<string, Record<string, Schema>>> = {
  'POST /api/v1/local/setup/': { password_protected: bool, password: text, name: text },
  'POST /api/v1/local/unlock/': { password: text },
  'POST /api/v1/local/recover/': { recovery_code: text, new_password: text },
  'POST /api/v1/local/password/': { current_password: text, new_password: text },
  'POST /api/v1/local/recovery-code/': { current_password: text },
  'POST /api/v1/local/settings/': { current_password: text, idle_minutes: int },
  'PATCH /api/v1/user/me/': { first_name: text, last_name: text },
  'POST /api/v1/images/import/': {
    paths: { type: 'array', items: { type: 'string', format: 'path' } },
    folder_id: { type: 'string', format: 'uuid' },
    tag_ids: { type: 'array', items: int },
    transfer: OPERATION,
  },
  'POST /api/v1/images/import-folder/': {
    path: { type: 'string', format: 'path' },
    folder_id: { type: 'string', format: 'uuid' },
    tag_ids: { type: 'array', items: int },
    transfer: OPERATION,
  },
  'POST /api/v1/library/export/': { path: { type: 'string', format: 'path' }, transfer: OPERATION },
  'POST /api/v1/library/import/': { path: { type: 'string', format: 'path' }, transfer: OPERATION },
  // Engine only (not in the OpenAPI): a path that is never a real backup, so the fuzz cannot restore one.
  'POST /api/v1/library/restore/': { path: { type: 'string', format: 'path' } },
  'POST /api/v1/images/bulk-move/': { ids, folder_id: { type: 'string', format: 'uuid' } },
  'POST /api/v1/images/bulk-restore/': { image_ids: ids },
  'POST /api/v1/images/{id}/score/': {},
};

const COMMON_QUERY = ['page_size', 'cursor', 'search', 'ordering', 'sig', 'format'];

/** Every operation of the OpenAPI, plus the engine's own main-only restore route. `bodies`: what the parts of a build add. */
export function operationsOf(
  spec: unknown,
  bodies: Readonly<Record<string, Record<string, Schema>>> = {},
): Operation[] {
  const api = spec as OpenApi;
  const named = api.components?.schemas ?? {};
  const resolve = (s: Schema | undefined, depth = 0): Schema => {
    if (!s || depth > 4) return {};
    if (s.$ref) return resolve(named[s.$ref.split('/').at(-1)!], depth + 1);
    if (s.allOf?.length === 1) return { ...resolve(s.allOf[0], depth + 1) };
    if (s.oneOf?.length) return resolve(s.oneOf[0], depth + 1);
    return {
      ...s,
      ...(s.items ? { items: resolve(s.items, depth + 1) } : {}),
      ...(s.properties
        ? {
            properties: Object.fromEntries(
              Object.entries(s.properties).map(([k, v]) => [k, resolve(v, depth + 1)]),
            ),
          }
        : {}),
    };
  };
  const out: Operation[] = [];
  for (const [path, methods] of Object.entries(api.paths)) {
    for (const [method, raw] of Object.entries(methods)) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;
      const op = raw as {
        parameters?: { name: string; in: string }[];
        requestBody?: { content?: Record<string, { schema?: Schema }> };
      };
      const key = `${method.toUpperCase()} ${path}`;
      const content = Object.values(op.requestBody?.content ?? {})[0];
      out.push({
        method: method.toUpperCase(),
        path,
        query: (op.parameters ?? []).filter((p) => p.in === 'query').map((p) => p.name),
        body: UNTYPED_BODIES[key] ?? bodies[key] ?? resolve(content?.schema).properties ?? {},
      });
    }
  }
  const restore = 'POST /api/v1/library/restore/';
  out.push({
    method: 'POST',
    path: '/api/v1/library/restore/',
    query: [],
    body: UNTYPED_BODIES[restore]!,
  });
  return out;
}

// -- values ------------------------------------------------------------------------------------------------------------

/** What the running engine holds that requests can name. */
export interface Pool {
  /** Ids by resource (`images`, `folders`, `tags`, `presets`, `batches`, `jobs`, `outputs`, and a module's own). */
  ids: Record<string, string[]>;
  /** Which resource a named id in a path is of, beside `PATH_IDS` (`FuzzPart.ids`). */
  names?: Readonly<Record<string, string>>;
  /** Paths for the routes that read or write them: only ever inside the run's own folders, or not absolute. */
  paths: string[];
}

/** Lone surrogates replaced: a URL or a form cannot carry them. */
const wellFormed = (s: string): string => Buffer.from(s).toString('utf8');

const NIL = '00000000-0000-4000-8000-000000000000';
const STRINGS = [
  '',
  ' ',
  'a',
  'Photo',
  'x'.repeat(300),
  'y'.repeat(20_000),
  '\u0000',
  'a\u0000b',
  '\u202e',
  '\ud800',
  '💥',
  '__proto__',
  'constructor',
  'null',
  'true',
  '-1',
  '0',
  '1e9',
  'NaN',
  '१',
  '../..',
  '%',
  "' OR 1=1 --",
  '{{7*7}}',
  '2026-13-45T99:99:99Z',
  '#zzzzzz',
  NIL,
];
const NUMBERS = [
  0,
  1,
  2,
  -1,
  3,
  16,
  64,
  100,
  501,
  1000,
  8193,
  65_536,
  2 ** 31,
  2 ** 53,
  1e308,
  0.5,
  -0,
];

function junk(rng: Rng, pool: Pool, depth = 0): Json {
  switch (rng.int(depth > 2 ? 4 : 7)) {
    case 0:
      return rng.pick(STRINGS);
    case 1:
      return rng.pick(NUMBERS);
    case 2:
      return rng.pick([null, true, false]);
    case 3:
      return rng.pick(Object.values(pool.ids).flat().concat(NIL));
    case 4:
      return Array.from({ length: rng.int(3) }, () => junk(rng, pool, depth + 1));
    case 5:
      return { [rng.pick(STRINGS.slice(0, 16))]: junk(rng, pool, depth + 1) };
    default:
      return rng.chance(0.5) ? [] : {};
  }
}

/** A value of the schema's shape most of the time, junk the rest. */
function value(rng: Rng, pool: Pool, schema: Schema, name: string, depth = 0): Json {
  if (schema.format === 'path') return rng.pick(pool.paths);
  if (rng.chance(0.3)) {
    const j = junk(rng, pool);
    // A random string never becomes an absolute path: the path routes write files.
    return j;
  }
  if (schema.enum?.length && rng.chance(0.9)) return rng.pick(schema.enum) as Json;
  switch (schema.type) {
    case 'integer':
    case 'number': {
      const near = [schema.minimum, schema.maximum]
        .filter((n): n is number => n !== undefined)
        .flatMap((n) => [n, n - 1, n + 1]);
      return rng.pick(near.length && rng.chance(0.5) ? near : NUMBERS);
    }
    case 'boolean':
      return rng.chance(0.5);
    case 'array':
      return Array.from({ length: rng.pick([0, 1, 1, 2, 3]) }, () =>
        value(rng, pool, schema.items ?? {}, name, depth + 1),
      );
    case 'object':
      return depth > 2
        ? {}
        : Object.fromEntries(
            Object.entries(schema.properties ?? {})
              .filter(() => rng.chance(0.4))
              .map(([k, s]) => [k, value(rng, pool, s, k, depth + 1)]),
          );
    default: {
      const resource = resourceOf(name);
      const known = resource ? (pool.ids[resource] ?? []) : [];
      if (known.length && rng.chance(0.8)) return rng.pick(known);
      if (schema.format === 'uuid') return rng.pick([NIL, 'not-a-uuid', ...known]);
      return rng.pick(STRINGS);
    }
  }
}

/** `folder_id`, `tag_ids`, `images`, `preset`...: which ids a field names. */
function resourceOf(name: string): string | null {
  const n = name.toLowerCase();
  for (const [part, resource] of [
    ['folder', 'folders'],
    ['parent', 'folders'],
    ['tag', 'tags'],
    ['preset', 'presets'],
    ['batch', 'batches'],
    ['job', 'jobs'],
    ['image', 'images'],
    ['ids', 'images'],
  ] as const)
    if (n.includes(part)) return resource;
  return null;
}

const BAD_SEGMENTS = [
  NIL,
  'abc',
  '-1',
  '0',
  '99999999999999999999',
  '%00',
  '%ff',
  '%2e%2e',
  '..%2f..%2f',
  '%20',
  'z'.repeat(2000),
  '__proto__',
];

/** The resource a named id in a path is of; `id` is one of what the path lists. */
const PATH_IDS: Readonly<Record<string, string>> = {
  output_id: 'outputs',
  batch_id: 'batches',
  platform: 'platforms',
};

function pathFor(rng: Rng, pool: Pool, op: Operation): string {
  const resource = op.path.split('/')[3] ?? '';
  return op.path.replace(/\{(\w+)\}/g, (_, name: string) => {
    const which = PATH_IDS[name] ?? pool.names?.[name] ?? resource;
    const known = pool.ids[which] ?? [];
    return known.length && rng.chance(0.75) ? rng.pick(known) : rng.pick(BAD_SEGMENTS);
  });
}

/** The query names each list reads, which the OpenAPI does not all list. */
export const VIEW_QUERY: Readonly<Record<string, readonly string[]>> = {
  '/api/v1/images/': [
    'include_count',
    'folder',
    'tags',
    'search',
    'is_deleted',
    'content_type',
    'has_ai_score',
    'ai_score_min',
    'ai_score_max',
    'created_after',
    'created_before',
  ],
  '/api/v1/folders/': ['parent'],
  '/api/v1/presets/': ['category'],
  '/api/v1/jobs/': ['status', 'batch_id'],
  '/api/v1/batches/': [
    'search',
    'tags',
    'content_type',
    'has_ai_score',
    'ai_score_min',
    'ai_score_max',
    'created_after',
    'created_before',
    'include_count',
    'include_stats',
  ],
  '/api/v1/batches/{id}/': ['include_stats'],
  '/api/v1/jobs/estimate/': ['width', 'height', 'scale'],
};

function queryFor(rng: Rng, pool: Pool, op: Operation): string {
  const own = [...new Set([...op.query, ...(VIEW_QUERY[op.path] ?? [])])];
  const names = [...new Set([...own, ...COMMON_QUERY])];
  const parts: string[] = [];
  for (const name of names) {
    if (!rng.chance(own.includes(name) ? (op.path.endsWith('/estimate/') ? 0.6 : 0.3) : 0.05))
      continue;
    const resource = resourceOf(name);
    const raw =
      resource && rng.chance(0.6) && pool.ids[resource]?.length
        ? rng.pick(pool.ids[resource]!)
        : String(rng.chance(0.6) ? rng.pick(NUMBERS) : rng.pick(STRINGS.slice(0, 18)));
    parts.push(`${name}=${encodeURIComponent(wellFormed(raw))}`);
    if (rng.chance(0.05)) parts.push(`${name}=${encodeURIComponent(wellFormed(raw))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

function bodyFor(rng: Rng, pool: Pool, op: Operation, request: RequestOptions): void {
  if (op.method === 'GET') return;
  const roll = rng.int(20);
  if (roll === 0) return; // no body
  if (roll === 1) {
    request.body = Buffer.from(rng.pick(['{', '[1,', 'nul', 'ÿþ', '{"a":1}x', '']));
    request.contentType = rng.pick(['application/json', 'application/json; charset=latin-9']);
    return;
  }
  if (roll === 2) {
    request.body = Buffer.from('--x\r\nContent-Disposition: form-data; name="file"');
    request.contentType = rng.pick([
      'multipart/form-data; boundary=x',
      'multipart/form-data',
      'text/plain',
      'application/x-www-form-urlencoded',
      ';;;',
    ]);
    return;
  }
  if (roll === 3) {
    request.json = junk(rng, pool);
    return;
  }
  const json: Record<string, Json> = {};
  const all = rng.chance(0.4);
  for (const [name, schema] of Object.entries(op.body))
    if (all || rng.chance(0.45)) json[name] = value(rng, pool, schema, name);
  if (rng.chance(0.08)) json[rng.pick(STRINGS.slice(2, 16))] = junk(rng, pool);
  request.json = json;
}

export function requestFor(rng: Rng, pool: Pool, op: Operation, main: boolean): RequestOptions {
  const auth: Auth =
    main && rng.chance(0.85)
      ? 'main'
      : rng.pick<Auth>([...Array<Auth>(20).fill('org'), 'session', 'launch', 'none']);
  const request: RequestOptions = {
    method: op.method,
    path: pathFor(rng, pool, op) + queryFor(rng, pool, op),
    auth,
  };
  bodyFor(rng, pool, op, request);
  const headers: Record<string, string> = {};
  if (rng.chance(0.03))
    headers['X-Organization-Id'] = rng.pick(['', 'abc', '-1', '999999', '1e0', ' 1 ', '1,1']);
  if (rng.chance(0.03)) headers.Accept = rng.pick(['text/html', 'application/xml', '*', ';', '']);
  if (rng.chance(0.02)) headers.Range = rng.pick(['bytes=0-1', 'bytes=999999999-', 'bytes=-', 'x']);
  if (rng.chance(0.02)) headers.Authorization = rng.pick(['Bearer ', 'Bearer x y', 'Basic x']);
  if (Object.keys(headers).length) request.headers = headers;
  return request;
}

// -- the verdict -------------------------------------------------------------------------------------------------------

const isStrings = (v: unknown): boolean =>
  Array.isArray(v)
    ? v.every(isStrings)
    : typeof v === 'string' ||
      (typeof v === 'object' && v !== null && Object.values(v).every(isStrings));

/** Why a response breaks the contract, or null. `url` is the request's path and query. */
export function violationOf(
  method: string,
  res: Pick<ApiResponse, 'status' | 'headers' | 'body'>,
  url = '',
): string | null {
  if (res.status >= 500) return `server error ${res.status}`;
  // Node refuses a request line past 16 KiB itself, with no body (accepted.json A-28).
  if (res.status === 431 && url.length > 16_000) return null;
  // The client's status 0: the connection was reset on a body over 1 MB.
  if (res.status === 0) return 'the connection was dropped';
  if (res.status < 400) return null;
  if (method === 'HEAD' || res.status === 416) return null;
  if (!(res.headers['content-type'] ?? '').includes('application/json'))
    return `${res.status} is not JSON (${res.headers['content-type'] ?? 'no content type'})`;
  let body: unknown;
  try {
    body = JSON.parse(res.body.toString('utf8'));
  } catch {
    return `${res.status} body does not parse as JSON`;
  }
  if (typeof body !== 'object' || body === null) return `${res.status} body is not an object`;
  if (Array.isArray(body)) return isStrings(body) ? null : `${res.status} is a list of non-strings`;
  const fields = body as Record<string, unknown>;
  if ('code' in fields && typeof fields.code !== 'string') {
    // `code` as a field name in the field errors.
    if (!isStrings(fields.code)) return `${res.status} "code" is not a string`;
  }
  if (typeof fields.detail === 'string' || typeof fields.code === 'string') return null;
  return Object.keys(fields).length > 0 && isStrings(fields)
    ? null
    : `${res.status} is neither {detail, code} nor field errors: ${res.body.toString('utf8').slice(0, 120)}`;
}

export interface Violation {
  operation: string;
  why: string;
  request: string;
}

export interface FuzzTally {
  requests: number;
  /** Requests sent per operation. */
  sent: Record<string, number>;
  /** Operations some request got past the gate and the session (anything but 401 and 403). */
  reached: Set<string>;
  statuses: Record<string, number>;
  violations: Violation[];
}

export const emptyTally = (): FuzzTally => ({
  requests: 0,
  sent: {},
  reached: new Set(),
  statuses: {},
  violations: [],
});

const describe = (r: RequestOptions): string => {
  const body =
    r.json !== undefined
      ? JSON.stringify(r.json)
      : r.body
        ? `raw ${r.contentType} ${JSON.stringify(Buffer.from(r.body).toString('latin1').slice(0, 60))}`
        : '';
  return `${r.method} ${r.path} auth=${r.auth} ${r.headers ? JSON.stringify(r.headers) : ''} ${body}`.slice(
    0,
    600,
  );
};

/** Sends `runs` requests of one operation and adds them to the tally. `after` sees every response. */
export async function fuzzOperation(
  rng: Rng,
  pool: Pool,
  op: Operation,
  options: {
    client: ApiClient;
    runs: number;
    main?: boolean;
    after?: (request: RequestOptions, response: ApiResponse) => Promise<void>;
  },
  tally: FuzzTally,
): Promise<void> {
  const name = `${op.method} ${op.path}`;
  for (let i = 0; i < options.runs; i++) {
    const request = requestFor(rng, pool, op, options.main ?? false);
    tally.requests++;
    tally.sent[name] = (tally.sent[name] ?? 0) + 1;
    let res: ApiResponse;
    try {
      res = await options.client.request(request);
    } catch (error) {
      // Node answers 431 and closes while a body is still being sent: the client may see only the reset (A-28).
      const reset = /ECONNRESET|EPIPE/.test((error as Error).message);
      if (reset && request.path.length > 16_000) continue;
      tally.violations.push({
        operation: name,
        why: `no answer: ${(error as Error).message}`,
        request: describe(request),
      });
      continue;
    }
    tally.statuses[res.status] = (tally.statuses[res.status] ?? 0) + 1;
    if (res.status !== 401 && res.status !== 403) tally.reached.add(name);
    const why = violationOf(op.method, res, request.path);
    if (why) tally.violations.push({ operation: name, why, request: describe(request) });
    await options.after?.(request, res);
  }
}
