// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What a module brings to these tests: its piece of the API's contract, its error codes' tests, what it answers to a
// recorded trace, and a harness of its own (`test/harness.ts`).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ApiClient, ApiResponse, RequestOptions } from './client.js';
import type { Pool, Schema } from './fuzz.js';
import type { Json } from './json.js';
import type { DiskEntry } from './disk.js';
import type { CodesFile } from './report.js';
import { dataRoots, defaultRoot } from './store.js';
import type { Trace } from './trace.js';

const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8')) as T;

export interface Contract {
  openapi: {
    paths: Record<string, Record<string, unknown>>;
    components: { schemas: Record<string, unknown> };
  };
  /** The error table's codes. */
  codes: Record<string, { statuses: number[]; extra: string[] }>;
}

interface ObjectSchema {
  properties?: Record<string, unknown>;
  required?: string[];
}

/** A module's piece (`<module>/conformance/contract.json`): no name in it is in the engine's contract or another module's. */
interface ContractPart {
  paths: Contract['openapi']['paths'];
  schemas: Record<string, unknown>;
  /** The fields it adds to shapes of the engine's contract, by the shape's name. */
  added?: Record<string, Required<Pick<ObjectSchema, 'properties'>> & ObjectSchema>;
  codes: Contract['codes'];
}

/** `into` with every entry of `from`; a name both have is a mistake. */
function add<T>(into: Record<string, T>, from: Record<string, T>, what: string): void {
  for (const [name, value] of Object.entries(from)) {
    if (Object.hasOwn(into, name)) throw new Error(`the contract has ${what} ${name} twice`);
    into[name] = value;
  }
}

/** The whole contract: `packages/contract`, and what each module adds. */
export function buildContract(root = defaultRoot()): Contract {
  const own = path.resolve(root, '..', 'packages', 'contract');
  const openapi = readJson<Contract['openapi']>(path.join(own, 'openapi.json'));
  const { codes } = readJson<{ codes: Contract['codes'] }>(path.join(own, 'errors.json'));
  for (const dir of dataRoots(root).slice(1)) {
    const file = path.join(dir, 'contract.json');
    if (!fs.existsSync(file)) continue;
    const part = readJson<ContractPart>(file);
    add(openapi.paths, part.paths, 'the path');
    add(openapi.components.schemas, part.schemas, 'the schema');
    add(codes, part.codes, 'the code');
    for (const [name, more] of Object.entries(part.added ?? {})) {
      const shape = openapi.components.schemas[name] as ObjectSchema | undefined;
      if (!shape?.properties) throw new Error(`the contract has no shape ${name} to add to`);
      add(shape.properties, more.properties, `${name}'s field`);
      if (more.required) shape.required = [...(shape.required ?? []), ...more.required];
    }
  }
  return { openapi, codes };
}

/** `codes.json`, and each module's own. */
export function loadCodes(root = defaultRoot()): CodesFile {
  const all: CodesFile = { tests: {}, pending: {} };
  for (const dir of dataRoots(root)) {
    const file = path.join(dir, 'codes.json');
    if (!fs.existsSync(file)) continue;
    const one = readJson<CodesFile>(file);
    add(all.tests, one.tests, 'the code');
    add(all.pending, one.pending, 'the code');
  }
  return all;
}

type Body = Record<string, Json>;

/** What a module's fuzz works with: the running engine, and what the requests can name. */
export interface FuzzTools {
  client: ApiClient;
  pool: Pool;
  /** Whether the first id of a resource still answers. */
  alive(resource: string): Promise<boolean>;
  /** The address asked until it says so, a minute at most. */
  poll(url: string, until: (body: Body) => boolean): Promise<Body>;
  /** A request that must succeed. */
  send(request: RequestOptions): Promise<Body>;
  sleep(ms: number): Promise<unknown>;
  /** A file of the fixtures, the engine's or a module's. */
  fixture(name: string): Buffer;
}

export interface FuzzPart {
  /** Resources its operations name by id, and their list's address. */
  single: Readonly<Record<string, string>>;
  /** The resource a named id in its paths is of (`{ note_id: 'notes' }`); `id` is one of what the path lists. */
  ids?: Readonly<Record<string, string>>;
  /** Files put beside the run's own, whose paths requests name. */
  files?: readonly DiskEntry[];
  /** More query names, by the path of the operation that reads them. */
  queries?: Readonly<Record<string, readonly string[]>>;
  /** The bodies its contract does not type: their field names. */
  bodies: Readonly<Record<string, Record<string, Schema>>>;
  /** Paths that need the shell's main token. */
  withMain: readonly string[];
  /** Makes what its operations name, where it is missing. */
  seed(tools: FuzzTools): Promise<void>;
  /** Undoes what a request made; true when the request was one of its own. */
  after(tools: FuzzTools, url: string, res: ApiResponse): Promise<boolean>;
}

/** What `<module>/test/harness.ts` exports as `harness`. The report loads that file with Node alone, which reads its types away
 *  and no more: of this package it may import types only. */
export interface PartHarness {
  /** Traces of its own that the in-process replay holds too. */
  traces?: readonly string[];
  /** An object of a recorded answer with the fields the module adds to it. Asked of every object, the inner ones first. */
  expected?(object: Record<string, Json>): Record<string, Json>;
  /** Puts beside a test's bundle (`dist/`) what the module's code looks for there. */
  stage?(distDir: string): Promise<void>;
  /** More environment for the development engine under test. */
  env?(): Readonly<Record<string, string>>;
  fuzz?: FuzzPart;
}

/** Every module's harness, in the order of their names. */
export async function partHarnesses(root = defaultRoot()): Promise<PartHarness[]> {
  const files = dataRoots(root)
    .slice(1)
    .map((dir) => path.resolve(dir, '..', 'test', 'harness.ts'))
    .filter((file) => fs.existsSync(file));
  return Promise.all(
    files.map(async (file) => {
      const module = (await import(/* @vite-ignore */ pathToFileURL(file).href)) as {
        harness: PartHarness;
      };
      return module.harness;
    }),
  );
}

/** Puts what every module needs beside a test's bundle. */
export async function stageParts(distDir: string, root = defaultRoot()): Promise<void> {
  for (const { stage } of await partHarnesses(root)) await stage?.(distDir);
}

type Step = Trace['steps'][number];

/** What the modules answer to steps of a recorded trace, by step (`<module>/conformance/answers/<trace>.json`). */
function ownAnswers(trace: string, root: string): Record<string, Step['response']> {
  const files = dataRoots(root)
    .slice(1)
    .map((dir) => path.join(dir, 'answers', `${trace}.json`))
    .filter((file) => fs.existsSync(file));
  return Object.assign({}, ...files.map((file) => readJson(file)));
}

/** A recorded trace with the modules in: a module's own answer to a step, and the fields the modules add. */
export async function forBuild(trace: Trace, root = defaultRoot()): Promise<Trace> {
  // a module's own trace has its fields already
  const recorded = fs.existsSync(path.join(root, 'traces', `${trace.name}.json`));
  const adds = (await partHarnesses(root)).flatMap((h) => (h.expected ? [h.expected] : []));
  const answers = ownAnswers(trace.name, root);
  if (!recorded || (adds.length === 0 && Object.keys(answers).length === 0)) return trace;
  return {
    ...trace,
    steps: trace.steps.map((step) => {
      const response = answers[step.name] ?? step.response;
      if (response.body.kind !== 'json') return { ...step, response };
      const value = adds.reduce((json, add) => mapObjects(json, add), response.body.value);
      return { ...step, response: { ...response, body: { ...response.body, value } } };
    }),
  };
}

/** `change` of every object in a JSON value, the innermost first. */
export function mapObjects(
  value: Json,
  change: (object: Record<string, Json>) => Record<string, Json>,
): Json {
  if (Array.isArray(value)) return value.map((one) => mapObjects(one, change));
  if (value === null || typeof value !== 'object') return value;
  return change(
    Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapObjects(v, change)])),
  );
}
