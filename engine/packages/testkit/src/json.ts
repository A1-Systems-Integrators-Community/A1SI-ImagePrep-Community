// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// JSON helpers of the conformance harness: a small path language, normalisation of the values that differ on every
// run (ids, timestamps, tokens, signatures), and a readable structural diff.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

type Segment =
  | { kind: 'key'; key: string }
  | { kind: 'index'; index: number }
  | { kind: 'any' }
  | { kind: 'deep'; key: string };

/**
 * `$.a.b`, `$.results[0].id`, `$.results[*].created_at`, `$.a.*.b`, `$..created_at` (the key at any depth).
 * `$` alone is the whole value.
 */
export function parsePath(pattern: string): Segment[] {
  if (!pattern.startsWith('$')) throw new Error(`path must start with $: ${pattern}`);
  const segments: Segment[] = [];
  const token = /\.\.([\w-]+)|\.([\w-]+)|\.\*|\[(\d+)\]|\[\*\]/y;
  let at = 1;
  while (at < pattern.length) {
    token.lastIndex = at;
    const m = token.exec(pattern);
    if (!m) throw new Error(`bad path ${pattern} at ${at}`);
    if (m[1] !== undefined) segments.push({ kind: 'deep', key: m[1] });
    else if (m[2] !== undefined) segments.push({ kind: 'key', key: m[2] });
    else if (m[3] !== undefined) segments.push({ kind: 'index', index: Number(m[3]) });
    else segments.push({ kind: 'any' });
    at = token.lastIndex;
  }
  return segments;
}

function isContainer(v: unknown): v is Json[] | { [key: string]: Json } {
  return typeof v === 'object' && v !== null;
}

/** The value at a plain path (keys and indexes only); undefined when absent. */
export function getPath(value: Json, pattern: string): Json | undefined {
  let current: Json | undefined = value;
  for (const s of parsePath(pattern)) {
    if (!isContainer(current)) return undefined;
    if (s.kind === 'key') current = Array.isArray(current) ? undefined : current[s.key];
    else if (s.kind === 'index') current = Array.isArray(current) ? current[s.index] : undefined;
    else throw new Error(`getPath takes a plain path, not ${pattern}`);
  }
  return current;
}

type Visit = (parent: Json[] | { [key: string]: Json }, key: string | number) => void;

function walk(node: Json, segments: Segment[], visit: Visit): void {
  const [head, ...rest] = segments;
  if (!head || !isContainer(node)) return;
  const entries: [string | number, Json][] = Array.isArray(node)
    ? node.map((v, i) => [i, v])
    : Object.entries(node);
  const step = (key: string | number, child: Json, remaining: Segment[]) => {
    if (remaining.length === 0) visit(node, key);
    else walk(child, remaining, visit);
  };
  for (const [key, child] of entries) {
    if (head.kind === 'key' && key === head.key) step(key, child, rest);
    else if (head.kind === 'index' && key === head.index) step(key, child, rest);
    else if (head.kind === 'any') step(key, child, rest);
    else if (head.kind === 'deep') {
      if (key === head.key) step(key, child, rest);
      else walk(child, segments, visit);
    }
  }
}

/** A copy without the values at the paths: object keys are deleted, array items become `<ignored>`. */
export function removePaths(value: Json, patterns: readonly string[]): Json {
  const copy = structuredClone(value);
  for (const pattern of patterns) {
    const segments = parsePath(pattern);
    if (segments.length === 0) return '<ignored>';
    walk(copy, segments, (parent, key) => {
      if (Array.isArray(parent)) parent[key as number] = '<ignored>';
      else delete parent[key as string];
    });
  }
  return copy;
}

/** A copy holding only the values at the paths (an object keyed by the pattern), for a step that pins a few fields. */
export function pickPaths(value: Json, patterns: readonly string[]): Json {
  const picked: { [key: string]: Json } = {};
  for (const pattern of patterns) {
    const found = getPath(value, pattern);
    picked[pattern] = found === undefined ? '<absent>' : found;
  }
  return picked;
}

function sortKey(v: Json): string {
  return typeof v === 'string' ? v : JSON.stringify(v);
}

/** A copy with the arrays at each path ordered by the value of `by` (a key of its items), the same on both sides. */
export function sortArrays(value: Json, rules: readonly { path: string; by: string }[]): Json {
  const copy = structuredClone(value);
  for (const rule of rules) {
    const segments = parsePath(rule.path);
    const order = (list: Json) => {
      if (!Array.isArray(list)) return;
      list.sort((a, b) => {
        const ka = isContainer(a) && !Array.isArray(a) ? sortKey(a[rule.by] ?? null) : sortKey(a);
        const kb = isContainer(b) && !Array.isArray(b) ? sortKey(b[rule.by] ?? null) : sortKey(b);
        return ka < kb ? -1 : ka > kb ? 1 : 0;
      });
    };
    if (segments.length === 0) order(copy);
    else
      walk(copy, segments, (parent, key) => order((parent as Record<string | number, Json>)[key]!));
  }
  return copy;
}

export interface Difference {
  path: string;
  expected: unknown;
  actual: unknown;
  note?: string;
}

export interface DiffOptions {
  /** Numbers within this absolute distance are equal (class S). */
  numberTolerance?: number;
  /** Stop after this many differences. */
  limit?: number;
}

/** Structural differences between two JSON values; `[]` when equal. */
export function diffJson(
  expected: Json,
  actual: Json,
  options: DiffOptions = {},
  path = '$',
  out: Difference[] = [],
): Difference[] {
  const limit = options.limit ?? 50;
  if (out.length >= limit) return out;
  const add = (note?: string) => out.push({ path, expected, actual, ...(note ? { note } : {}) });
  if (typeof expected === 'number' && typeof actual === 'number') {
    const tolerance = options.numberTolerance ?? 0;
    if (Math.abs(expected - actual) > tolerance) add();
  } else if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) add('one is a list, the other is not');
    else {
      if (expected.length !== actual.length)
        add(`length ${expected.length} against ${actual.length}`);
      const n = Math.min(expected.length, actual.length);
      for (let i = 0; i < n; i++) diffJson(expected[i]!, actual[i]!, options, `${path}[${i}]`, out);
    }
  } else if (isContainer(expected) && isContainer(actual)) {
    const e = expected as { [key: string]: Json };
    const a = actual as { [key: string]: Json };
    for (const key of Object.keys(e)) {
      if (!(key in a)) {
        out.push({ path: `${path}.${key}`, expected: e[key], actual: undefined, note: 'missing' });
      } else diffJson(e[key]!, a[key]!, options, `${path}.${key}`, out);
    }
    for (const key of Object.keys(a)) {
      if (!(key in e))
        out.push({
          path: `${path}.${key}`,
          expected: undefined,
          actual: a[key],
          note: 'unexpected',
        });
    }
  } else if (expected !== actual) add();
  return out;
}

export interface NormaliseOptions {
  /** Origins (`http://127.0.0.1:8003`) the server writes into links; replaced by `<origin>`. */
  origins?: readonly string[];
  /** Object keys whose string value is a secret and is replaced by a marker of its length and alphabet. */
  secretKeys?: readonly string[];
  /** Further `[pattern, replacement]` rules for a scenario's own strings (global regular expressions). */
  rules?: readonly { pattern: string; replace: string }[];
}

// Lower-case and hyphenated, the form the API emits ids in: an upper-case or 32-hex id is left as it is, so it fails
// the replay.
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const TIMESTAMP = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.(\d+))?(Z|[+-]\d\d:\d\d)?/g;

/** `<ts:Z.6>`, `<ts:+00:00.6>`, `<ts:Z.3>`: the zone form and the fraction digits are part of the marker, so a Z for
 *  +00:00 or milliseconds for microseconds fail. No fraction is the six-digit class: the API's
 *  format leaves the fraction out when the microsecond is 0, so a time that lands on a whole second (about 1 in 1,000
 *  for a millisecond clock) is the same form as every other. */
function timestampMarker(
  _all: string,
  fraction: string | undefined,
  zone: string | undefined,
): string {
  const digits = fraction?.length ?? 0;
  return `<ts:${zone ?? 'none'}.${digits === 0 ? 6 : digits}>`;
}

/** `<secret:43 b64url>`, `<secret:0 empty>`: the length and the alphabet are checked, the value is not. */
export function secretMarker(value: string): string {
  const kind =
    value === ''
      ? 'empty'
      : /^[A-Za-z0-9_-]+$/.test(value)
        ? 'b64url'
        : /^[\x21-\x7e]+$/.test(value)
          ? 'printable'
          : 'other';
  return `<secret:${value.length} ${kind}>`;
}
const SIGNATURE = /([?&]sig=)[^&"\s]+/g;
/** What every scenario normalises: the local account's random user name (`local-<16 hex>`). */
export const DEFAULT_RULES = [{ pattern: 'local-[0-9a-f]{16}', replace: 'local-<id>' }];
export const DEFAULT_SECRET_KEYS = ['token', 'recovery_code', 'secret', 'password'];

/**
 * Replaces what differs on every run with a stable placeholder: ids by `<uuid:N>` (N is the order of first
 * appearance in the trace, so two runs that relate ids the same way agree), timestamps, `?sig=` values, the server's
 * origin and secret fields. One instance is used for a whole trace.
 */
export class Normaliser {
  private readonly uuids = new Map<string, number>();
  private readonly options: NormaliseOptions;

  constructor(options: NormaliseOptions = {}) {
    this.options = options;
  }

  string(text: string): string {
    let out = text;
    for (const origin of this.options.origins ?? []) out = out.split(origin).join('<origin>');
    out = out.replace(UUID, (id) => {
      const key = id.toLowerCase();
      if (!this.uuids.has(key)) this.uuids.set(key, this.uuids.size + 1);
      return `<uuid:${this.uuids.get(key)}>`;
    });
    out = out.replace(SIGNATURE, '$1<sig>').replace(TIMESTAMP, timestampMarker);
    for (const rule of [...DEFAULT_RULES, ...(this.options.rules ?? [])])
      out = out.replace(new RegExp(rule.pattern, 'g'), rule.replace);
    return out;
  }

  value(v: Json): Json {
    if (typeof v === 'string') return this.string(v);
    if (Array.isArray(v)) return v.map((item) => this.value(item));
    if (isContainer(v)) {
      const secrets = this.options.secretKeys ?? DEFAULT_SECRET_KEYS;
      const out: { [key: string]: Json } = {};
      for (const [key, item] of Object.entries(v)) {
        out[key] =
          typeof item === 'string' && secrets.includes(key) ? secretMarker(item) : this.value(item);
      }
      return out;
    }
    return v;
  }
}
