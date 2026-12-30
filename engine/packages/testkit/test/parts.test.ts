// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What a module adds to the contract, the codes, the recorded traces and the harness, on a tree made for the test;
// and this tree's own whole contract.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildContract,
  dataRoots,
  defaultRoot,
  forBuild,
  loadCodes,
  mapObjects,
  partHarnesses,
  stageParts,
  type Json,
  type Trace,
} from '../src/index.js';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const write = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
};

/** An engine folder with one path, schema and code; returns its `conformance`. */
function tree(): string {
  const engine = fs.mkdtempSync(path.join(os.tmpdir(), 'parts-'));
  made.push(engine);
  write(path.join(engine, 'packages/contract/openapi.json'), {
    paths: { '/a/': {} },
    components: { schemas: { A: { properties: { id: {} }, required: ['id'] }, Name: {} } },
  });
  write(path.join(engine, 'packages/contract/errors.json'), {
    codes: { lost: { statuses: [404], extra: [] } },
  });
  const root = path.join(engine, 'conformance');
  write(path.join(root, 'codes.json'), { tests: { lost: { test: 'x', why: 'y' } }, pending: {} });
  return root;
}
const part = (root: string, file: string, module = 'one') =>
  path.resolve(root, '..', 'extra', module, file);

describe('a module', () => {
  it('adds its paths, schemas and codes; without one the contract is the engine’s', () => {
    const root = tree();
    expect(Object.keys(buildContract(root).openapi.paths)).toEqual(['/a/']);
    expect(Object.keys(loadCodes(root).tests)).toEqual(['lost']);
    const own = { paths: { '/b/': {} }, schemas: { B: {} }, codes: { found: { statuses: [200] } } };
    write(part(root, 'conformance/contract.json'), own);
    write(part(root, 'conformance/codes.json'), {
      tests: {},
      pending: { found: { task: 't', why: 'w' } },
    });
    const { openapi, codes } = buildContract(root);
    expect(Object.keys(openapi.paths)).toEqual(['/a/', '/b/']);
    expect(Object.keys(openapi.components.schemas)).toEqual(['A', 'Name', 'B']);
    expect(Object.keys(codes)).toEqual(['lost', 'found']);
    expect(Object.keys(loadCodes(root).pending)).toEqual(['found']);
  });

  it('may not repeat a name', () => {
    for (const own of [
      { paths: { '/a/': {} }, schemas: {}, codes: {} },
      { paths: {}, schemas: { A: {} }, codes: {} },
      { paths: {}, schemas: {}, codes: { lost: {} } },
    ]) {
      const root = tree();
      write(part(root, 'conformance/contract.json'), own);
      expect(() => buildContract(root)).toThrow(/twice/);
    }
  });

  it('adds fields to a shape of the contract: beside its own, required only if the module says so', () => {
    const root = tree();
    const none = { paths: {}, schemas: {}, codes: {} };
    const adds = (added: unknown) =>
      write(part(root, 'conformance/contract.json'), { ...none, added });
    adds({ A: { properties: { sketch: { type: 'boolean' }, note: {} }, required: ['sketch'] } });
    write(part(root, 'conformance/contract.json', 'two'), {
      ...none,
      added: { A: { properties: { stamp: {} } } },
    });
    expect(buildContract(root).openapi.components.schemas.A).toEqual({
      properties: { id: {}, sketch: { type: 'boolean' }, note: {}, stamp: {} },
      required: ['id', 'sketch'],
    });
    adds({ A: { properties: { id: {} } } });
    expect(() => buildContract(root)).toThrow("A's field id twice");
    for (const shape of ['Gone', 'Name']) {
      adds({ [shape]: { properties: { x: {} } } });
      expect(() => buildContract(root)).toThrow(`no shape ${shape} to add to`);
    }
  });

  it('brings a harness, which puts its files beside a bundle', async () => {
    const root = tree();
    expect(await partHarnesses(root)).toEqual([]);
    write(part(root, 'conformance/accepted.json'), { accepted: [] });
    write(
      part(root, 'test/harness.ts'),
      `import fs from 'node:fs';\nexport const harness = { traces: ['own'], stage: async (dir: string) => fs.writeFileSync(dir + '/tool', 'x') };\n`,
    );
    expect((await partHarnesses(root)).flatMap((h) => h.traces ?? [])).toEqual(['own']);
    const dist = path.join(root, '..', 'dist');
    fs.mkdirSync(dist);
    await stageParts(dist, root);
    expect(fs.readFileSync(path.join(dist, 'tool'), 'utf8')).toBe('x');
  });
});

describe('a recorded trace with modules', () => {
  const json = (value: Json) => ({
    status: 200,
    headers: {},
    body: { kind: 'json' as const, value },
  });
  const trace: Trace = {
    version: 1,
    name: 'base',
    steps: [
      {
        name: 'the list',
        request: { path: '/a/' },
        response: json([{ id: 1, tags: [{ id: 2 }] }]),
      },
      { name: 'the import', request: { path: '/b/' }, response: json({ code: 'unsupported' }) },
      {
        name: 'gone',
        request: { path: '/c/' },
        response: { status: 204, headers: {}, body: { kind: 'none' } },
      },
    ],
  };
  const bodies = (t: Trace) =>
    t.steps.map((s) => (s.response.body.kind === 'json' ? s.response.body.value : null));
  /** A harness that adds `field` to every object with an id. */
  const adding = (field: string) =>
    `export const harness = { expected: (o) => ('id' in o ? { ...o, ${field}: true } : o) };\n`;
  const module = (root: string, name: string, harness?: string) => {
    write(part(root, 'conformance/accepted.json', name), { accepted: [] });
    if (harness) write(part(root, 'test/harness.ts', name), harness);
  };
  const recorded = () => {
    const root = tree();
    write(path.join(root, 'traces', 'base.json'), trace);
    return root;
  };

  it('is as it was recorded where no module answers otherwise', async () => {
    const root = recorded();
    expect(await forBuild(trace, root)).toBe(trace);
    module(root, 'one', 'export const harness = {};\n');
    expect(await forBuild(trace, root)).toBe(trace);
  });

  it('has the fields each module adds, and a module’s own answer to a step', async () => {
    const root = recorded();
    module(root, 'one', adding('sketch'));
    module(root, 'two', adding('stamp'));
    write(part(root, 'conformance/answers/base.json', 'two'), {
      'the import': json({ code: 'too_many', id: 3 }),
    });
    const changed = await forBuild(trace, root);
    expect(bodies(changed)).toEqual([
      [{ id: 1, tags: [{ id: 2, sketch: true, stamp: true }], sketch: true, stamp: true }],
      // the answer is one module's: the others' fields are added to it all the same
      { code: 'too_many', id: 3, sketch: true, stamp: true },
      null,
    ]);
    expect(changed.steps.map((s) => s.name)).toEqual(trace.steps.map((s) => s.name));
    expect(bodies(trace)[0]).toEqual([{ id: 1, tags: [{ id: 2 }] }]); // the recording itself is untouched
  });

  it('a trace of a module’s own has everything in it already', async () => {
    const root = recorded();
    module(root, 'one', adding('sketch'));
    const own = { ...trace, name: 'own' };
    write(part(root, 'conformance/traces/own.json'), own);
    expect(await forBuild(own, root)).toBe(own);
  });

  it('mapObjects changes every object, the inner ones first, and nothing else', () => {
    const seen: string[] = [];
    const value = mapObjects({ a: [1, 'x', null, { b: true }], c: { d: [] } }, (object) => {
      seen.push(Object.keys(object).join());
      return { ...object, n: Object.keys(object).length };
    });
    expect(value).toEqual({ a: [1, 'x', null, { b: true, n: 1 }], c: { d: [], n: 1 }, n: 2 });
    expect(seen).toEqual(['b', 'd', 'a,c']);
    expect(mapObjects('x', () => ({}))).toBe('x');
  });
});

it('every harness of this tree loads in Node alone, as the report loads it', () => {
  const files = dataRoots(defaultRoot())
    .slice(1)
    .map((dir) => path.resolve(dir, '..', 'test', 'harness.ts'))
    .filter((file) => fs.existsSync(file));
  for (const file of files) {
    const code = `const { harness } = await import(${JSON.stringify(pathToFileURL(file).href)}); if (!harness) throw 1;`;
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
      encoding: 'utf8',
    });
    expect([file, run.status, run.status === 0 ? '' : run.stderr]).toEqual([file, 0, '']);
  }
});

describe("this tree's whole contract", () => {
  const { openapi, codes } = buildContract();

  it('names every operation once and refers only to schemas it has', () => {
    const ids = Object.values(openapi.paths).flatMap((item) =>
      Object.values(item).map((op) => (op as { operationId: string }).operationId),
    );
    expect(new Set(ids).size).toBe(ids.length);
    const names = new Set(Object.keys(openapi.components.schemas));
    const refs = [
      ...JSON.stringify(openapi).matchAll(/"\$ref":"#\/components\/schemas\/([^"]+)"/g),
    ];
    for (const [, name] of refs) expect(names.has(name!), name).toBe(true);
  });

  it('has a status or a note for every code, and a listed code is one of them', () => {
    for (const [code, entry] of Object.entries(codes) as [
      string,
      { statuses: number[]; note?: string },
    ][])
      expect(entry.statuses.length > 0 || !!entry.note, code).toBe(true);
    const listed = loadCodes();
    for (const code of [...Object.keys(listed.tests), ...Object.keys(listed.pending)])
      expect(Object.hasOwn(codes, code), code).toBe(true);
  });
});
