// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What holds each accepted difference, a suite that must read its data, a coverage file that may be stale, and which
// accepted entries a replay against the built sidecar may use.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  acceptedItems,
  bootServer,
  checkSteps,
  coverageItem,
  defaultRoot,
  goldenSource,
  loadAccepted,
  loadTrace,
  mentions,
  newestChange,
  replayTrace,
  type AcceptedDifference,
  type StepsFile,
  type SuiteResult,
} from '../src/index.js';
import { acceptedFor } from '../src/cli.js';

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function temp(files: Record<string, string> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'holds-'));
  temps.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

describe('which accepted entries a replay may use', () => {
  const entry = (over: Partial<AcceptedDifference> = {}): AcceptedDifference => ({
    id: 'A-1',
    trace: 'proof',
    step: 'health with the launch token',
    paths: ['status'],
    reason: 'r',
    owner: 'o',
    decision: 'first version',
    ...over,
  });

  it('gives the built sidecar every entry but the package-only ones, and the stub and an attached engine none', () => {
    const all = [entry({ id: 'A-1' }), entry({ id: 'A-2', packageOnly: true })];
    expect(acceptedFor('ts', all).map((a) => a.id)).toEqual(['A-1']);
    expect(acceptedFor('child:/x/sidecar.mjs', all).map((a) => a.id)).toEqual(['A-1']);
    expect(acceptedFor('stub', all)).toEqual([]);
    expect(acceptedFor('attach:http://127.0.0.1:8003', all)).toEqual([]);
  });

  it('keeps the real exif entries out of the sidecar replay (A-20 is package-only)', () => {
    const real = loadAccepted(defaultRoot()).accepted;
    const packageOnly = real.filter((a) => a.packageOnly).map((a) => a.id);
    expect(packageOnly.sort()).toEqual(['A-20']);
    const sidecar = acceptedFor('ts', real).map((a) => a.id);
    for (const id of packageOnly) expect(sidecar).not.toContain(id);
  });

  it('a sidecar replay whose body differs where a package-only entry would absorb it fails; the package replay passes', async () => {
    // The same shape as A-20 (an exif_data the engine did not fill in), on a step the stub serves.
    const trace = loadTrace(defaultRoot(), 'proof');
    trace.steps[0]!.response.status = 201;
    const absorbing = entry({ packageOnly: true });
    const run = async (accepted: AcceptedDifference[]) => {
      const server = await bootServer();
      try {
        return await replayTrace(
          trace,
          { client: server.client(), root: defaultRoot(), origins: [server.baseUrl] },
          goldenSource(defaultRoot()),
          accepted,
        );
      } finally {
        await server.close();
      }
    };
    expect((await run(acceptedFor('ts', [absorbing]))).ok).toBe(false);
    expect((await run([absorbing])).ok).toBe(true);
  });
});

describe('what holds each accepted difference', () => {
  const suite = (file: string, titles: string[], over: Partial<SuiteResult> = {}): SuiteResult => ({
    file,
    passed: titles.length,
    failed: 0,
    skipped: 0,
    failures: [],
    passedTitles: titles,
    ...over,
  });
  const base = (results: SuiteResult[]) => ({
    staleIds: [] as string[],
    results: new Map(results.map((r) => [r.file, r])),
    pixelCases: { 'case-a': 'A-P1', 'case-b': undefined } as Record<string, string | undefined>,
    cvCases: { 'cv-a': 'A-C1' } as Record<string, string | undefined>,
    pixelSuite: 'engine/p.test.ts',
    cvSuite: 'engine/c.test.ts',
    packageReplays: ['engine/lib.test.ts'],
  });
  const entries = [
    { id: 'A-1', trace: 'gate' },
    { id: 'A-2', trace: 'formats', packageOnly: true },
    { id: 'A-P1', golden: ['case-a'] },
    { id: 'A-C1', cvGolden: ['cv-a'], test: 'packages/x/test/c.test.ts' },
    { id: 'A-T1', test: 'packages/x/test/a.test.ts' },
    { id: 'A-T2', test: 'packages/x/test/b.test.ts' },
  ];
  const results = () => [
    suite('engine/p.test.ts', ['p']),
    suite('engine/c.test.ts', ['c']),
    suite('engine/lib.test.ts', ['l']),
    suite('engine/packages/x/test/a.test.ts', ['A-T1 pins the refusal']),
    suite('engine/packages/x/test/b.test.ts', ['it refuses']),
    suite('engine/packages/x/test/c.test.ts', ['A-C1 keeps the bound']),
  ];

  it('says what each kind of entry is held by, with the counts', () => {
    const [item] = acceptedItems(entries, base(results()));
    expect(item).toMatchObject({ status: 'met', detail: [] });
    expect(item!.line).toContain('6 entries');
    expect(item!.line).toContain('Trace 1 ');
    expect(item!.line).toContain('1 package-only');
    expect(item!.line).toContain('golden and cv 2');
    expect(item!.line).toContain(
      'test 3 (a cv entry may be in both) (the named file passes, 2 also name the entry in a passing test',
    );
    expect(item!.line).toContain('1 only in the file');
    expect(item!.line).toContain('cannot be read from a test');
  });

  it('fails a stale trace entry, a test that did not pass and a golden that is not loosened any more', () => {
    const input = base(results());
    input.staleIds = ['A-1'];
    input.pixelCases['case-a'] = undefined;
    input.results.set(
      'engine/packages/x/test/a.test.ts',
      suite('engine/packages/x/test/a.test.ts', [], { failed: 1 }),
    );
    const detail = acceptedItems(entries, input)[0]!.detail!;
    expect(detail).toEqual([
      'A-1: covers no difference any more',
      'A-P1: case case-a is not loosened by this entry (the case names none)',
      'A-T1: test packages/x/test/a.test.ts did not pass',
    ]);
  });

  it('fails when the golden suite or the package replays it relies on did not pass', () => {
    const input = base(
      results().filter((r) => r.file !== 'engine/p.test.ts' && r.file !== 'engine/lib.test.ts'),
    );
    const detail = acceptedItems(entries, input)[0]!.detail!;
    expect(detail).toContain('A-P1: the golden suite engine/p.test.ts did not pass');
    expect(detail).toContain(
      'package-only entries are held by engine/lib.test.ts, which did not pass',
    );
  });

  it('names a cv case that another entry loosened', () => {
    const input = base(results());
    input.cvCases['cv-a'] = 'A-C2';
    expect(acceptedItems(entries, input)[0]!.detail).toEqual([
      'A-C1: case cv-a is not loosened by this entry (the case names A-C2)',
    ]);
  });
});

describe('a suite must read the data it is listed for', () => {
  const file = (): StepsFile => ({
    suites: { 'conf/pixels/cases.json': ['t/golden.test.ts'] },
    order: { data: 'conf/order.json', test: 't/order.test.ts' },
    steps: { one: { goldens: [{ data: 'conf/pixels/cases.json', id: 'c1' }] } },
  });
  const repo = (source: string) =>
    temp({
      'conf/pixels/cases.json': JSON.stringify({ cases: [{ id: 'c1' }] }),
      't/golden.test.ts': source,
      't/order.test.ts': '',
    });

  it('names the folder and the file in its source', () => {
    expect(mentions("path.join(root, 'pixels', 'cases.json')", 'conf/pixels/cases.json')).toBe(
      true,
    );
    expect(mentions("read('cases.json')", 'conf/pixels/cases.json')).toBe(false);
    expect(mentions('for (const c of []) it(c)', 'conf/pixels/cases.json')).toBe(false);
  });

  it('is covered when the suite reads the data, and a problem when it no longer does', () => {
    const ok = checkSteps(file(), ['one'], repo("read('pixels/cases.json')"));
    expect(ok).toMatchObject({ covered: 1, problems: [] });
    const emptied = checkSteps(file(), ['one'], repo('for (const c of cases) it(c.id, () => {});'));
    expect(emptied.covered).toBe(0);
    expect(emptied.problems).toEqual([
      'one: no suite of conf/pixels/cases.json reads it (none mentions its folder and file name)',
    ]);
  });
});

describe('a stale coverage file', () => {
  const istanbul = (src: string) =>
    JSON.stringify({
      [src]: {
        statementMap: { '0': { start: { line: 1 } } },
        s: { '0': 1 },
      },
    });

  it('finds the first source or test file changed after a time, and none before', () => {
    const dir = temp({
      'packages/p/src/a.ts': 'x',
      'packages/p/test/a.test.ts': 'x',
      'packages/p/node_modules/m/i.js': 'x',
    });
    const packages = path.join(dir, 'packages');
    expect(newestChange(packages, Date.now() + 60_000)).toBeNull();
    expect(newestChange(packages, 0)).toMatch(/^p\/(src|test)\//);
    expect(newestChange(path.join(dir, 'nowhere'), 0)).toBeNull();
  });

  it('counts fresh numbers, and does not count numbers older than the code', () => {
    const dir = temp({ 'packages/p/src/a.ts': 'x' });
    const cov = path.join(dir, 'coverage', 'coverage-final.json');
    fs.mkdirSync(path.dirname(cov));
    fs.writeFileSync(cov, istanbul(path.join(dir, 'packages', 'p', 'src', 'a.ts')));
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(cov, later, later);
    expect(coverageItem(dir)).toMatchObject({ status: 'met' });
    const earlier = new Date(Date.now() - 3_600_000);
    fs.utimesSync(cov, earlier, earlier);
    const stale = coverageItem(dir);
    expect(stale.status).toBe('pending');
    expect(stale.line).toContain('stale, not counted');
    expect(stale.line).toContain('p/src/a.ts');
  });

  it('counts the packages of the modules too, and sees when one of them has changed', () => {
    const dir = temp({ 'packages/p/src/a.ts': 'x', 'extra/m/src/b.ts': 'x' });
    const at = (...parts: string[]) => path.join(dir, ...parts);
    const old = new Date(Date.now() - 3_600_000);
    fs.utimesSync(at('packages/p/src/a.ts'), old, old);
    fs.mkdirSync(at('coverage'));
    const cov = at('coverage', 'coverage-final.json');
    fs.writeFileSync(cov, istanbul(at('extra', 'm', 'src', 'b.ts')));
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(cov, later, later);
    expect(coverageItem(dir).line).toContain('(1 of 1 lines, packages 1,');
    // the engine's own package is older than the numbers, the module's is newer
    const between = new Date(Date.now() - 1_800_000);
    fs.utimesSync(cov, between, between);
    expect(coverageItem(dir)).toMatchObject({
      status: 'pending',
      line: expect.stringContaining('m/src/b.ts changed: stale') as string,
    });
  });
});
