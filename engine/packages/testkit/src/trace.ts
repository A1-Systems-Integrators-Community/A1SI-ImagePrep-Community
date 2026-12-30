// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Scenarios, recorded traces and their replay.
//
// A scenario is data (`engine/conformance/scenarios/*.json`): ordered HTTP steps with captured variables. Recording runs
// it against a running engine and stores each step with its normalised response as a trace
// (`engine/conformance/traces/*.json`). Replay runs the same steps against another engine and diffs every response
// against the trace. Recording and replay share `runSteps`, so they cannot drift apart.
import fs from 'node:fs';
import path from 'node:path';
import { holderOf } from './store.js';
import { ApiClient, type Auth, type RequestOptions } from './client.js';
import { materializeDisk, type DiskEntry } from './disk.js';
import { compareGolden, formatGolden, type GoldenResult, type GoldenSpec } from './golden.js';
import {
  diffJson,
  getPath,
  Normaliser,
  pickPaths,
  removePaths,
  sortArrays,
  type Difference,
  type Json,
  type NormaliseOptions,
} from './json.js';

export interface StepRequest {
  method?: string;
  path: string;
  auth?: Auth;
  headers?: Record<string, string>;
  json?: Json;
  /** A fixture sent as the raw body. */
  bodyFixture?: { fixture: string; type: string };
  /** A raw text body (a malformed JSON document, say). */
  bodyText?: { text: string; type: string };
  /** `length` bytes of `fill` (an oversize body), generated, never stored. */
  bodyBytes?: { length: number; fill?: string; type: string };
}

export interface StepSpec {
  name: string;
  request: StepRequest;
  /** variable name -> path in the JSON response (`$.id`), usable as `{{name}}` in later steps. */
  capture?: Record<string, string>;
  /** Paths left out of the comparison (ids' timestamps and the like). `headers.<name>` keeps only that the header is
   *  there (a countdown's value depends on how long the request took). */
  ignore?: string[];
  /** Compare only these paths. */
  pick?: string[];
  /** Order these arrays by a key before comparing. */
  sort?: { path: string; by: string }[];
  /** Repeat the request until the value at `path` is one of `until`. */
  poll?: { path: string; until: Json[]; intervalMs?: number; timeoutMs?: number };
  /** The response body is a binary golden. */
  golden?: GoldenSpec;
}

export interface ScenarioSpec {
  name: string;
  description?: string;
  /** The stub engine (`--target stub`) serves this scenario; the others wait for the real engine. */
  stub?: boolean;
  /** How the engine is started: as the shell starts the app (`desktop`), or through the development launcher. */
  start?: 'desktop' | 'development';
  /** Ignored in every step. */
  ignore?: string[];
  normalise?: Pick<NormaliseOptions, 'rules' | 'secretKeys'>;
  /** Files the run makes before the first step: `{{disk}}` is their folder, `{{data}}` the engine's data folder. */
  disk?: DiskEntry[];
  steps: StepSpec[];
}

export type RecordedBody =
  | { kind: 'none' }
  | { kind: 'json'; value: Json }
  | { kind: 'text'; value: string }
  | { kind: 'zip'; names: string[] }
  | { kind: 'golden'; id: string }
  | { kind: 'binary'; contentType: string };

export interface RecordedResponse {
  status: number;
  headers: Record<string, string>;
  body: RecordedBody;
}

export interface Trace extends Omit<ScenarioSpec, 'steps'> {
  version: 1;
  steps: (StepSpec & { response: RecordedResponse })[];
}

export interface RunContext {
  client: ApiClient;
  /** Fixture paths in scenarios are relative to this folder (`engine/conformance`). */
  root: string;
  /** Origins the server writes into links, normalised to `<origin>`. */
  origins?: string[];
  /** The engine's data folder, for a scenario with `disk` entries inside it. */
  dataDir?: string;
}

export interface StepOutcome {
  spec: StepSpec;
  response: RecordedResponse;
  /** The raw body, for a golden step. */
  goldenBytes?: Uint8Array;
  /** What the observation compared. */
  checked: string[];
  /** Set when the step could not run (a replay only): why. */
  failure?: string;
}

/** The response headers a trace pins: the type, the download name, caching, the redirect and auth hints, CORS and the
 * security headers (a missing one fails as much as a different one). */
export const KEPT_HEADERS = [
  'content-type',
  'content-disposition',
  'cache-control',
  'retry-after',
  'www-authenticate',
  'allow',
  'location',
  'access-control-allow-origin',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-allow-credentials',
  'access-control-expose-headers',
  'access-control-max-age',
  'x-content-type-options',
  'x-frame-options',
  'referrer-policy',
  'cross-origin-opener-policy',
  'content-security-policy',
  'strict-transport-security',
];

export function interpolate(value: Json, vars: Record<string, Json>): Json {
  if (typeof value === 'string') {
    const whole = /^\{\{(\w+)\}\}$/.exec(value);
    const lookup = (name: string) => {
      if (!(name in vars)) throw new Error(`unknown variable {{${name}}}`);
      return vars[name]!;
    };
    if (whole) return lookup(whole[1]!);
    return value.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(lookup(name)));
  }
  if (Array.isArray(value)) return value.map((v) => interpolate(v, vars));
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, interpolate(v, vars)]));
  }
  return value;
}

function mediaType(header: string): string {
  const parts = header
    .split(';')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  // JSON is UTF-8 whether or not the header says so (RFC 8259): a recorded response may omit the parameter, Fastify
  // adds it.
  if (parts[0] === 'application/json') return parts.filter((p) => p !== 'charset=utf-8').join('; ');
  return parts.join('; ');
}

/** The central directory's member names (sorted) of a ZIP, or null when it is not one. */
export function zipNames(zip: Uint8Array): string[] | null {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) return null;
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const names: string[] = [];
  for (let i = 0; i < count && at + 46 <= zip.length; i++) {
    const nameLength = view.getUint16(at + 28, true);
    const extra = view.getUint16(at + 30, true);
    const comment = view.getUint16(at + 32, true);
    names.push(Buffer.from(zip.subarray(at + 46, at + 46 + nameLength)).toString('utf8'));
    at += 46 + nameLength + extra + comment;
  }
  return names.sort();
}

function readFixture(root: string, fixture: string): Buffer {
  const dir = holderOf(root, fixture);
  const file = path.resolve(dir, fixture);
  if (!file.startsWith(path.resolve(dir) + path.sep))
    throw new Error(`fixture outside the conformance folder: ${fixture}`);
  return fs.readFileSync(file);
}

function buildRequest(spec: StepSpec, vars: Record<string, Json>, root: string): RequestOptions {
  const r = interpolate(spec.request as unknown as Json, vars) as unknown as StepRequest;
  const options: RequestOptions = {
    method: r.method ?? 'GET',
    path: r.path,
    auth: r.auth ?? 'org',
    headers: r.headers,
  };
  if (r.json !== undefined) options.json = r.json;
  if (r.bodyText) {
    options.body = Buffer.from(r.bodyText.text);
    options.contentType = r.bodyText.type;
  }
  if (r.bodyBytes) {
    options.body = Buffer.alloc(r.bodyBytes.length, r.bodyBytes.fill ?? 'a');
    options.contentType = r.bodyBytes.type;
  }
  if (r.bodyFixture) {
    options.body = readFixture(root, r.bodyFixture.fixture);
    options.contentType = r.bodyFixture.type;
  }
  return options;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Run every step against `ctx.client`; each response is observed (normalised) as the trace stores it. */
export async function runSteps(
  spec: ScenarioSpec,
  ctx: RunContext,
  tolerant = false,
): Promise<StepOutcome[]> {
  const normaliser = new Normaliser({ origins: ctx.origins, ...spec.normalise });
  const vars: Record<string, Json> = {};
  const disk = spec.disk
    ? materializeDisk(spec.disk, (f) => readFixture(ctx.root, f), ctx.dataDir ?? '')
    : null;
  if (disk) vars.disk = disk.dir;
  if (ctx.dataDir) vars.data = ctx.dataDir;
  try {
    return await runAll(spec, ctx, vars, normaliser, tolerant);
  } finally {
    disk?.cleanup();
  }
}

async function runAll(
  spec: ScenarioSpec,
  ctx: RunContext,
  vars: Record<string, Json>,
  normaliser: Normaliser,
  tolerant: boolean,
): Promise<StepOutcome[]> {
  const outcomes: StepOutcome[] = [];
  for (const step of spec.steps) {
    if (outcomes.some((o) => o.failure)) {
      // A replay that cannot go on (a variable a missing route never gave): the rest did not run, and says so.
      outcomes.push({
        spec: step,
        response: NOT_RUN,
        checked: [],
        failure: 'not run: an earlier step failed',
      });
      continue;
    }
    try {
      outcomes.push(await runStep(step, spec, ctx, vars, normaliser));
    } catch (error) {
      if (!tolerant) throw error;
      outcomes.push({
        spec: step,
        response: NOT_RUN,
        checked: [],
        failure: (error as Error).message,
      });
    }
  }
  return outcomes;
}

const NOT_RUN: RecordedResponse = { status: 0, headers: {}, body: { kind: 'none' } };

async function runStep(
  step: StepSpec,
  spec: ScenarioSpec,
  ctx: RunContext,
  vars: Record<string, Json>,
  normaliser: Normaliser,
): Promise<StepOutcome> {
  const request = buildRequest(step, vars, ctx.root);
  let res = await ctx.client.request(request);
  if (step.poll) {
    const deadline = Date.now() + (step.poll.timeoutMs ?? 60_000);
    for (;;) {
      const seen = res.headers['content-type']?.includes('json')
        ? getPath(res.json(), step.poll.path)
        : undefined;
      if (seen !== undefined && step.poll.until.includes(seen)) break;
      if (Date.now() > deadline)
        throw new Error(
          `step "${step.name}": ${step.poll.path} was never one of ${JSON.stringify(step.poll.until)}`,
        );
      await sleep(step.poll.intervalMs ?? 250);
      res = await ctx.client.request(request);
    }
  }
  const isJson = (res.headers['content-type'] ?? '').includes('json') && res.body.length > 0;
  const body = isJson ? res.json() : null;
  for (const [name, pointer] of Object.entries(step.capture ?? {})) {
    const found = body === null ? undefined : getPath(body, pointer);
    if (found === undefined)
      throw new Error(`step "${step.name}": nothing at ${pointer} to capture as ${name}`);
    vars[name] = found;
    if (name === 'session') ctx.client.session = String(found);
    if (name === 'org') ctx.client.org = String(found);
  }
  return observe(step, res, body, spec, normaliser);
}

function observe(
  step: StepSpec,
  res: { status: number; headers: Record<string, string>; body: Buffer },
  json: Json | null,
  spec: ScenarioSpec,
  normaliser: Normaliser,
): StepOutcome {
  const headers: Record<string, string> = {};
  for (const name of KEPT_HEADERS) {
    const value = res.headers[name];
    // An empty body has no type worth comparing (a recorded empty preflight is labelled text/html).
    if (name === 'content-type' && res.body.length === 0) continue;
    if (value === undefined) continue;
    // Allow is required on a 405 only (recorded responses carry it on every answer: noise); it is a set, in no fixed
    // order.
    if (name === 'allow' && res.status !== 405) continue;
    if (name === 'allow')
      headers[name] = value
        .split(',')
        .map((m) => m.trim())
        .sort()
        .join(', ');
    else headers[name] = name === 'content-type' ? mediaType(value) : normaliser.string(value);
  }
  for (const path of step.ignore ?? []) {
    const name = path.startsWith('headers.') ? path.slice(8) : null;
    if (name && name in headers) headers[name] = '<any>';
  }
  const checked = ['status', 'headers'];
  const type = headers['content-type'] ?? '';
  const ok = res.status >= 200 && res.status < 300;
  let body: RecordedBody;
  let goldenBytes: Uint8Array | undefined;
  if (res.body.length === 0) {
    body = { kind: 'none' };
    checked.push('body:empty');
  } else if (step.golden && ok) {
    body = { kind: 'golden', id: step.golden.id };
    goldenBytes = res.body;
    checked.push(`golden:${step.golden.class}`);
  } else if (json !== null || type.includes('json')) {
    let value: Json = json ?? (JSON.parse(res.body.toString('utf8')) as Json);
    if (step.sort) value = sortArrays(value, step.sort);
    const paths = [...(spec.ignore ?? []), ...(step.ignore ?? [])];
    value = removePaths(
      value,
      paths.filter((p) => !p.startsWith('headers.')),
    );
    if (step.pick) value = pickPaths(value, step.pick);
    body = { kind: 'json', value: normaliser.value(value) };
    checked.push(step.pick ? `body:json(${step.pick.length} fields)` : 'body:json');
  } else if (type.startsWith('text/')) {
    body = { kind: 'text', value: normaliser.string(res.body.toString('utf8')) };
    checked.push('body:text');
  } else {
    const names = type.includes('zip') ? zipNames(res.body) : null;
    if (names) {
      body = { kind: 'zip', names: names.map((n) => normaliser.string(n)) };
      checked.push('body:zip names');
    } else {
      body = { kind: 'binary', contentType: type };
      checked.push('body:binary (type only)');
    }
  }
  return { spec: step, response: { status: res.status, headers, body }, goldenBytes, checked };
}

/** Run a scenario against a running engine and return the trace and the golden bodies to store. */
export async function recordScenario(
  spec: ScenarioSpec,
  ctx: RunContext,
): Promise<{ trace: Trace; goldens: { spec: GoldenSpec; bytes: Uint8Array }[] }> {
  const outcomes = await runSteps(spec, ctx);
  const { steps: _steps, ...head } = spec;
  void _steps;
  const trace: Trace = {
    ...head,
    version: 1,
    steps: outcomes.map((o) => ({ ...o.spec, response: o.response })),
  };
  const goldens = outcomes.flatMap((o) =>
    o.goldenBytes && o.spec.golden ? [{ spec: o.spec.golden, bytes: o.goldenBytes }] : [],
  );
  return { trace, goldens };
}

/** A known, decided difference between the engine and the recorded behaviour (`engine/conformance/accepted.json`). */
export interface AcceptedDifference {
  id: string;
  /** The trace and step it covers (HTTP differences); a pixel entry names `golden` cases instead. */
  trace?: string;
  /** The step's name. */
  step?: string;
  /** Difference paths it covers, by prefix (`status`, `headers.content-type`, `body`). */
  paths?: string[];
  /** A difference of the packages' own replays only (they run without the sidecar's exif probe): the built sidecar has
   * none, so the replay against it does not call the entry stale. */
  packageOnly?: boolean;
  /** Pixel-golden case ids of `conformance/pixels/cases.json` this entry loosens. */
  golden?: string[];
  /** Case ids of `conformance/cv/cases.json` this entry loosens; may come with a `test`. */
  cvGolden?: string[];
  /** A behaviour no trace or golden can show (a refusal the recorded behaviour does not have): the engine test, relative to
   * `engine/`, that pins it. */
  test?: string;
  /** With `test`, a numeric case (the scorer's corpus): the file it loosens... */
  file?: string;
  /** ...and the largest difference it allows there... */
  maxDiff?: number;
  /** ...and per named sub-measure (a scorer test's key), where the default bound is not enough. */
  maxTestDiff?: Record<string, number>;
  reason: string;
  /** The package, or the file, the difference belongs to. */
  owner: string;
  /** What accepted it: an issue or pull request (`#12`), `first version`, or a record of the kind `X-12`. */
  decision: string;
}

export interface StepReport {
  name: string;
  ok: boolean;
  checked: string[];
  differences: Difference[];
  /** Differences an `accepted.json` entry covers: shown, never failing. */
  accepted?: { id: string; difference: Difference }[];
  golden?: GoldenResult;
}

export interface ReplayReport {
  scenario: string;
  ok: boolean;
  steps: StepReport[];
}

export interface GoldenSource {
  /** The golden's stored bytes (and lossless reference), by id. */
  load(id: string): { spec: GoldenSpec; bytes: Uint8Array; ref?: Uint8Array };
}

export function traceToSpec(trace: Trace): ScenarioSpec {
  return {
    ...trace,
    steps: trace.steps.map(({ response: _response, ...step }) => {
      void _response;
      return step;
    }),
  };
}

/** Replay a trace against `ctx.client`'s server and diff every response with the recorded one. */
export async function replayTrace(
  trace: Trace,
  ctx: RunContext,
  goldens?: GoldenSource,
  accepted: readonly AcceptedDifference[] = [],
): Promise<ReplayReport> {
  const outcomes = await runSteps(traceToSpec(trace), ctx, true);
  const steps: StepReport[] = outcomes.map((outcome, i) => {
    if (outcome.failure) {
      const differences = [{ path: 'step', expected: 'runs', actual: outcome.failure }];
      return { name: outcome.spec.name, ok: false, checked: [], differences };
    }
    const want = trace.steps[i]!.response;
    const got = outcome.response;
    const differences: Difference[] = [];
    if (want.status !== got.status)
      differences.push({ path: 'status', expected: want.status, actual: got.status });
    differences.push(
      ...diffJson(want.headers, got.headers).map((d) => ({
        ...d,
        path: `headers${d.path.slice(1)}`,
      })),
    );
    let golden: GoldenResult | undefined;
    if (want.body.kind !== got.body.kind) {
      differences.push({ path: 'body.kind', expected: want.body.kind, actual: got.body.kind });
    } else if (want.body.kind === 'golden' && outcome.goldenBytes) {
      if (!goldens)
        throw new Error(`step "${outcome.spec.name}" has a golden but no golden source was given`);
      const stored = goldens.load(want.body.id);
      golden = compareGolden(
        stored.spec,
        { bytes: stored.bytes, ref: stored.ref },
        outcome.goldenBytes,
      );
    } else if (want.body.kind !== 'none') {
      differences.push(
        ...diffJson(want.body as unknown as Json, got.body as unknown as Json).map((d) => ({
          ...d,
          path: `body${d.path.slice(1)}`,
        })),
      );
    }
    const covered: { id: string; difference: Difference }[] = [];
    const remaining = differences.filter((d) => {
      const entry = accepted.find(
        (a) =>
          a.trace === trace.name &&
          a.step === outcome.spec.name &&
          (a.paths ?? []).some(
            (p) => d.path === p || d.path.startsWith(`${p}.`) || d.path.startsWith(`${p}[`),
          ),
      );
      if (entry) covered.push({ id: entry.id, difference: d });
      return !entry;
    });
    const ok = remaining.length === 0 && (golden?.ok ?? true);
    return {
      name: outcome.spec.name,
      ok,
      checked: outcome.checked,
      differences: remaining,
      ...(covered.length ? { accepted: covered } : {}),
      golden,
    };
  });
  return { scenario: trace.name, ok: steps.every((s) => s.ok), steps };
}

/** Entries of the replayed traces that covered nothing: the difference is gone, so the entry must go too. */
export function staleAccepted(
  reports: readonly ReplayReport[],
  accepted: readonly AcceptedDifference[],
): string[] {
  const replayed = new Set(reports.map((r) => r.scenario));
  const used = new Set(
    reports.flatMap((r) => r.steps.flatMap((s) => (s.accepted ?? []).map((a) => a.id))),
  );
  return accepted
    .filter(
      (a) => a.trace !== undefined && !a.packageOnly && replayed.has(a.trace) && !used.has(a.id),
    )
    .map((a) => a.id);
}

const show = (v: unknown) => (v === undefined ? '(absent)' : JSON.stringify(v));

export function formatReport(report: ReplayReport): string {
  const lines = [
    `trace ${report.scenario}: ${report.ok ? 'PASS' : 'FAIL'} (${report.steps.length} steps)`,
  ];
  for (const step of report.steps) {
    lines.push(`  ${step.ok ? 'ok  ' : 'FAIL'} ${step.name}  [${step.checked.join(', ')}]`);
    for (const d of step.differences) {
      lines.push(
        `       ${d.path}: expected ${show(d.expected)}, got ${show(d.actual)}${d.note ? ` (${d.note})` : ''}`,
      );
    }
    for (const a of step.accepted ?? []) {
      lines.push(`       accepted ${a.id}: ${a.difference.path}`);
    }
    if (step.golden && !step.golden.ok)
      lines.push(
        ...formatGolden(step.golden)
          .split('\n')
          .map((l) => `       ${l}`),
      );
  }
  return lines.join('\n');
}
