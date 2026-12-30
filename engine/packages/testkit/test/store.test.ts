// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkData,
  dataSize,
  goldenSource,
  listScenarios,
  listTraces,
  loadAccepted,
  loadManifest,
  loadTrace,
  writeRecording,
  type Trace,
} from '../src/index.js';
import { gradient, jpegBytes, png } from './helpers.js';

const temps: string[] = [];
const temp = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temps.push(dir);
  return dir;
};
/** A conformance folder in an engine folder of its own (what is beside it is looked through for modules). */
const conformanceRoot = () => {
  const root = path.join(temp('engine-'), 'conformance');
  fs.mkdirSync(root);
  return root;
};
afterEach(() => {
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const trace = (name: string, goldenId?: string): Trace => ({
  version: 1,
  name,
  steps: [
    {
      name: 's',
      request: { path: '/x' },
      response: {
        status: 200,
        headers: {},
        body: goldenId ? { kind: 'golden', id: goldenId } : { kind: 'none' },
      },
    },
  ],
});

describe('writeRecording and checkData', () => {
  it('stores a trace, a golden and a manifest entry, and checks clean', () => {
    const root = conformanceRoot();
    writeRecording(root, trace('t', 'g1'), [
      { spec: { id: 'g1', class: 'X' }, bytes: png(gradient()) },
    ]);
    expect(listTraces(root)).toEqual(['t']);
    expect(loadManifest(root).goldens[0]).toMatchObject({
      id: 'g1',
      scenario: 't',
      file: 't/g1.png',
      class: 'X',
      bytes: expect.any(Number),
    });
    expect(goldenSource(root).load('g1').bytes.length).toBeGreaterThan(0);
    expect(checkData(root)).toEqual([]);
    expect(dataSize(root).total).toBeGreaterThan(0);
  });

  it('replaces a scenario when it is recorded again, and sorts the manifest', () => {
    const root = conformanceRoot();
    writeRecording(root, trace('b', 'zz'), [
      { spec: { id: 'zz', class: 'P' }, bytes: png(gradient()) },
    ]);
    writeRecording(root, trace('a', 'aa'), [
      { spec: { id: 'aa', class: 'V' }, bytes: jpegBytes(gradient()) },
    ]);
    writeRecording(root, trace('b', 'zz'), [
      { spec: { id: 'zz', class: 'P' }, bytes: png(gradient(5, 5)) },
    ]);
    expect(loadManifest(root).goldens.map((g) => g.id)).toEqual(['aa', 'zz']);
    expect(loadManifest(root).goldens[0]!.file).toBe('a/aa.jpg');
  });

  it('stores a JSON golden, a reference image and an undecodable class R image', () => {
    const root = conformanceRoot();
    const webpLike = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP'), Buffer.from('....')]);
    writeRecording(root, trace('t'), [
      { spec: { id: 'j', class: 'S', json: true }, bytes: Buffer.from('{"a":1}') },
      { spec: { id: 'w', class: 'P' }, bytes: webpLike, ref: png(gradient()) },
      { spec: { id: 'r', class: 'R' }, bytes: webpLike },
    ]);
    const files = loadManifest(root).goldens.map((g) => [g.id, g.file, g.ref]);
    expect(files).toEqual([
      ['j', 't/j.json', undefined],
      ['r', 't/r.webp', undefined],
      ['w', 't/w.webp', 't/w.ref.png'],
    ]);
    expect(goldenSource(root).load('w').ref).toBeDefined();
    writeRecording(root, trace('u'), [
      { spec: { id: 'u', class: 'R' }, bytes: Buffer.from('opaque') },
    ]);
    expect(loadManifest(root).goldens.find((g) => g.id === 'u')?.file).toBe('u/u.bin');
  });

  it('refuses to store a golden the replay could not compare', () => {
    const root = conformanceRoot();
    const webpLike = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP'), Buffer.from('....')]);
    expect(() =>
      writeRecording(root, trace('t'), [{ spec: { id: 'w', class: 'P' }, bytes: webpLike }]),
    ).toThrow(/no decoder for webp/);
  });

  it('finds a changed golden, a missing file, an unknown id, a bad tolerance and a blown budget', () => {
    const root = conformanceRoot();
    writeRecording(root, trace('t', 'g'), [
      { spec: { id: 'g', class: 'P' }, bytes: png(gradient()) },
      { spec: { id: 'h', class: 'P' }, bytes: png(gradient(5, 5)) },
      {
        spec: { id: 'i', class: 'P', tolerance: { meanAbs: 2 }, accepted: 'nope' },
        bytes: png(gradient(6, 6)),
      },
      { spec: { id: 'k', class: 'P' }, bytes: png(gradient(7, 7)), ref: png(gradient(7, 7)) },
    ]);
    fs.appendFileSync(path.join(root, 'goldens', 't', 'g.png'), 'x');
    fs.rmSync(path.join(root, 'goldens', 't', 'h.png'));
    fs.rmSync(path.join(root, 'goldens', 't', 'k.ref.png'));
    const manifest = loadManifest(root);
    manifest.goldens.push({
      ...manifest.goldens[0]!,
      id: 'loose',
      tolerance: { meanAbs: 9 },
      accepted: undefined,
    });
    fs.writeFileSync(path.join(root, 'goldens', 'manifest.json'), JSON.stringify(manifest));
    fs.writeFileSync(path.join(root, 'traces', 'x.json'), JSON.stringify(trace('x', 'ghost')));
    const problems = checkData(root, 10).join('\n');
    expect(problems).toMatch(/golden g: t\/g.png differs from the manifest's sha256/);
    expect(problems).toMatch(/golden h: t\/h.png is missing/);
    expect(problems).toMatch(/golden loose: a tolerance override needs an accepted.json entry/);
    expect(problems).toMatch(/golden i: accepted "nope" is not in accepted.json/);
    expect(problems).toMatch(/golden k: t\/k.ref.png is missing/);
    expect(problems).toMatch(/trace x: step "s" names golden ghost/);
    expect(problems).toMatch(/over the 10 budget/);
  });

  it('accepts a tolerance override that accepted.json lists', () => {
    const root = conformanceRoot();
    writeRecording(root, trace('t'), [
      {
        spec: { id: 'i', class: 'P', tolerance: { meanAbs: 2 }, accepted: 'A-P01' },
        bytes: png(gradient()),
      },
    ]);
    fs.writeFileSync(
      path.join(root, 'accepted.json'),
      JSON.stringify({
        accepted: [
          {
            id: 'A-P01',
            trace: 't',
            step: 's',
            paths: ['golden'],
            reason: 'sharp sharpen',
            owner: 'packages/pixels',
            decision: 'first version',
          },
        ],
      }),
    );
    expect(loadAccepted(root).accepted).toHaveLength(1);
    expect(checkData(root)).toEqual([]);
  });

  it('requires a reason, an owner, a decision, paths and a real step on every accepted entry', () => {
    const root = conformanceRoot();
    writeRecording(root, trace('t'), []);
    const good = {
      id: 'A-1',
      trace: 't',
      step: 's',
      paths: ['status'],
      reason: 'r',
      owner: 'o',
      decision: 'first version',
    };
    const bad = {
      id: 'A-1',
      trace: 'nope',
      step: 's',
      paths: [],
      reason: ' ',
      owner: '',
      decision: 'whim',
    };
    const write = (accepted: object[]) =>
      fs.writeFileSync(path.join(root, 'accepted.json'), JSON.stringify({ accepted }));
    write([good]);
    expect(checkData(root)).toEqual([]);
    write([good, { ...good, step: 'missing' }, bad]);
    const text = checkData(root).join('\n');
    expect(text).toMatch(/accepted A-1: id is missing or repeated/);
    expect(text).toMatch(/needs a reason/);
    expect(text).toMatch(/needs an owner/);
    expect(text).toMatch(/needs a decision/);
    expect(text).toMatch(/needs paths/);
    expect(text).toMatch(/trace nope does not exist/);
    expect(text).toMatch(/trace t has no step "missing"/);
    // a behaviour entry names an engine test that exists (relative to engine/, the conformance root's parent)
    const engine = temp('engine-');
    const conformance = path.join(engine, 'conformance');
    fs.mkdirSync(conformance);
    fs.mkdirSync(path.join(engine, 'pinned'));
    fs.writeFileSync(path.join(engine, 'pinned', 'a.test.ts'), "it('pins A-9', () => {});\n");
    fs.writeFileSync(path.join(engine, 'pinned', 'other.test.ts'), '// names nothing\n');
    // the id only in comments does not count
    fs.writeFileSync(
      path.join(engine, 'pinned', 'comment.test.ts'),
      "// A-9 here\n/* and A-9\n there */\nit('x', () => {}); // A-9\n",
    );
    const behaviour = {
      id: 'A-9',
      test: 'pinned/a.test.ts',
      reason: 'r',
      owner: 'o',
      decision: 'first version',
    };
    const writeTo = (accepted: object[]) =>
      fs.writeFileSync(path.join(conformance, 'accepted.json'), JSON.stringify({ accepted }));
    writeTo([behaviour]);
    expect(checkData(conformance)).toEqual([]);
    writeTo([{ ...behaviour, test: 'pinned/gone.test.ts' }]);
    expect(checkData(conformance).join('\n')).toMatch(/test pinned\/gone.test.ts does not exist/);
    writeTo([{ ...behaviour, test: 'pinned' }]); // a folder is not a test
    expect(checkData(conformance).join('\n')).toMatch(/test pinned does not exist/);
    // the test must name the entry, so an entry cannot point at any test that happens to exist
    writeTo([{ ...behaviour, test: 'pinned/other.test.ts' }]);
    expect(checkData(conformance).join('\n')).toMatch(
      /test pinned\/other.test.ts does not name A-9/,
    );
    writeTo([{ ...behaviour, test: 'pinned/comment.test.ts' }]);
    expect(checkData(conformance).join('\n')).toMatch(/does not name A-9 outside a comment/);
    // a numeric entry also names its file and a positive maxDiff
    writeTo([{ ...behaviour, file: 'x.png', maxDiff: 0.02 }]);
    expect(checkData(conformance)).toEqual([]);
    writeTo([{ ...behaviour, file: 'x.png', maxDiff: 0.02, maxTestDiff: { noise: 0.5 } }]);
    expect(checkData(conformance)).toEqual([]);
    for (const loose of [
      { maxDiff: 0.02 },
      { file: 'x.png' },
      { file: 'x.png', maxDiff: -1 },
      { file: 'x.png', maxDiff: 0.02, maxTestDiff: { noise: 0 } },
      { file: 'x.png', maxDiff: 0.02, maxTestDiff: null },
      { maxTestDiff: { noise: 0.5 } },
    ]) {
      writeTo([{ ...behaviour, ...loose }]);
      expect(checkData(conformance).join('\n'), JSON.stringify(loose)).toMatch(
        /needs a (file|positive maxDiff)|maxTestDiff needs/,
      );
    }
  });

  it('is empty and sound with no data, and lists scenarios', () => {
    const root = conformanceRoot();
    expect(checkData(root)).toEqual([]);
    expect(loadAccepted(root)).toEqual({ accepted: [] });
    expect(listScenarios(root)).toEqual([]);
    fs.mkdirSync(path.join(root, 'scenarios'));
    fs.writeFileSync(path.join(root, 'scenarios', 'b.json'), '{}');
    fs.writeFileSync(path.join(root, 'scenarios', 'a.json'), '{}');
    fs.writeFileSync(path.join(root, 'scenarios', 'note.txt'), '');
    expect(listScenarios(root)).toEqual(['a', 'b']);
    expect(() => goldenSource(root).load('nope')).toThrow(/not in goldens\/manifest.json/);
  });
  it("reads a module's own scenarios, traces and accepted entries beside the engine's", () => {
    const engine = fs.mkdtempSync(path.join(os.tmpdir(), 'conformance-module-'));
    const core = path.join(engine, 'conformance');
    const own = path.join(engine, 'extra', 'm', 'conformance');
    for (const dir of [core, own]) fs.mkdirSync(path.join(dir, 'traces'), { recursive: true });
    fs.writeFileSync(path.join(core, 'traces', 'a.json'), '{"name":"a","steps":[]}');
    fs.writeFileSync(path.join(own, 'traces', 'b.json'), '{"name":"b","steps":[]}');
    fs.writeFileSync(path.join(own, 'accepted.json'), '{"accepted":[{"id":"A-1"}]}');
    expect(listTraces(core)).toEqual(['a', 'b']);
    expect(loadTrace(core, 'b').name).toBe('b');
    expect(loadAccepted(core).accepted).toHaveLength(1);
    fs.rmSync(engine, { recursive: true, force: true });
  });
});
