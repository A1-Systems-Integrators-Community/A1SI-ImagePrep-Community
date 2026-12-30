// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The conformance report's parts, each proved on a small case it can get wrong (the real data is `cli.test.ts`).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  checkSteps,
  coverageItem,
  coverageLines,
  formatFullReport,
  playwrightItems,
  reportExit,
  runSuites,
  statusOf,
  stepItems,
  suiteItems,
  traceItems,
  codeItems,
  tracedCodes,
  type CodesFile,
  type SuiteResult,
  type Trace,
  type Item,
  type ReplayReport,
  type Report,
  type StepsFile,
} from '../src/index.js';

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function temp(files: Record<string, string> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-'));
  temps.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

describe('statusOf', () => {
  const item = (status: Item['status']): Item => ({ line: 'x', status });
  it('is failed over pending over met', () => {
    expect(statusOf([item('met'), item('met')])).toBe('met');
    expect(statusOf([item('met'), item('pending')])).toBe('pending');
    expect(statusOf([item('pending'), item('failed'), item('met')])).toBe('failed');
    expect(statusOf([])).toBe('met');
  });
});

describe('coverage', () => {
  const file = (lines: number[], hits: number[]) => ({
    statementMap: Object.fromEntries(lines.map((l, i) => [String(i), { start: { line: l } }])),
    s: Object.fromEntries(hits.map((h, i) => [String(i), h])),
  });

  it('counts lines per package, source files only, a line once', () => {
    const lines = coverageLines(
      {
        '/e/packages/a/src/x.ts': file([1, 1, 2, 3], [1, 0, 1, 0]),
        '/e/packages/a/test/y.ts': file([1], [1]),
        '/e/packages/b/src/z.ts': file([1], [0]),
        '/elsewhere/q.ts': file([1], [1]),
      },
      '/e/packages',
    );
    expect(lines).toEqual({ a: { total: 3, covered: 2 }, b: { total: 1, covered: 0 } });
  });

  it('is pending without a coverage file, and judges the total against 95%', () => {
    const none = temp();
    expect(coverageItem(none).status).toBe('pending');
    const make = (hits: number) => {
      const dir = temp({
        'coverage/coverage-final.json': JSON.stringify({
          [path.join(fs.realpathSync(os.tmpdir()), 'x')]: {},
        }),
      });
      const src = path.join(dir, 'packages', 'p', 'src', 'a.ts');
      fs.writeFileSync(
        path.join(dir, 'coverage', 'coverage-final.json'),
        JSON.stringify({
          [src]: file([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], [1, 1, 1, 1, 1, 1, 1, 1, 1, hits]),
        }),
      );
      return coverageItem(dir);
    };
    expect(make(1)).toMatchObject({ status: 'met' });
    expect(make(0)).toMatchObject({ status: 'pending' });
    expect(make(0).line).toContain('90.0%');
  });
});

describe('the trace items', () => {
  const report = (scenario: string, ok: boolean): ReplayReport => ({
    scenario,
    ok,
    steps: [
      { name: 's1', ok: true, differences: [], checked: [] },
      { name: 's2', ok, differences: [], checked: [] },
    ] as ReplayReport['steps'],
  });

  it('passes when every trace does, and says how many steps ran', () => {
    const items = traceItems('ts', [report('a', true)], [], [], 3);
    expect(items.map((i) => i.status)).toEqual(['met', 'met']);
    expect(items[0]!.line).toContain('1 of 1 pass (2 steps)');
  });

  it('fails a broken trace, and a trace that fails with nothing pinned', () => {
    const broken = traceItems('ts', [report('a', false)], [], [], 0);
    expect(broken[0]).toMatchObject({ status: 'failed', detail: ['a: s2'] });
  });

  describe('a trace waiting for routes not built, pinned to the steps that fail today', () => {
    const pin = (steps: string[]) => ({ a: { task: '1.64', steps } });

    it('is pending, with its owner, when it fails at exactly the pinned steps', () => {
      const items = traceItems('ts', [report('a', false)], [], [], 0, pin(['s2']));
      expect(items[0]!.status).toBe('met');
      expect(items[1]).toMatchObject({ status: 'pending', owner: '1.64' });
      expect(items[1]!.line).toContain('1 of 2 steps');
    });

    it('fails on a step that fails and is not pinned (a regression hidden by the wait)', () => {
      const items = traceItems('ts', [report('a', false)], [], [], 0, pin(['elsewhere']));
      expect(items[0]!.status).toBe('failed');
      expect(items[0]!.detail).toEqual([
        'a: step "s2" fails and is not listed in owners.json "traces"',
        'a: step "elsewhere" passes now: delete it from owners.json "traces"',
      ]);
    });

    it('fails when a pinned step passes now, or the whole trace does', () => {
      const partly = {
        scenario: 'a',
        ok: false,
        steps: [
          { name: 's1', ok: false, differences: [], checked: [] },
          { name: 's2', ok: true, differences: [], checked: [] },
        ] as ReplayReport['steps'],
      };
      const one = traceItems('ts', [partly], [], [], 0, pin(['s1', 's2']));
      expect(one[0]!.detail).toEqual([
        'a: step "s2" passes now: delete it from owners.json "traces"',
      ]);
      const all = traceItems('ts', [report('a', true)], [], [], 0, pin(['s2']));
      expect(all[0]).toMatchObject({ status: 'failed' });
      expect(all[0]!.detail![0]).toContain('passes now: delete it from owners.json');
    });

    it('fails when the listed trace is not a trace that was replayed', () => {
      const items = traceItems('ts', [report('b', true)], [], [], 0, pin(['s2']));
      expect(items[0]).toMatchObject({ status: 'failed' });
      expect(items[0]!.detail).toEqual([
        'a is listed in owners.json "traces" but is not a trace that was replayed',
      ]);
    });
  });

  it('fails with no trace at all, lists traces a target does not serve, and a stale accepted entry', () => {
    expect(traceItems('stub', [], [], [], 0)[0]!.status).toBe('failed');
    const items = traceItems('stub', [report('a', true)], ['b', 'c'], ['A-9'], 1);
    expect(items.find((i) => i.line.includes('does not serve'))).toMatchObject({
      status: 'pending',
    });
    expect(items.at(-1)).toMatchObject({
      status: 'failed',
      detail: ['A-9 covers no difference any more: delete it'],
    });
  });
});

describe('every error code is checked somewhere', () => {
  const trace = (value: unknown): Trace => ({
    version: 1,
    name: 't',
    steps: [
      {
        name: 's',
        request: { path: '/' },
        response: { status: 400, headers: {}, body: { kind: 'json', value: value as never } },
      },
    ],
  });
  const suite = (file: string, passedTitles: string[], failed = 0): SuiteResult => ({
    file,
    passed: passedTitles.length,
    failed,
    skipped: 0,
    failures: [],
    passedTitles,
  });
  const file: CodesFile = {
    tests: { b_code: { test: 'x.test.ts', why: 'a race' } },
    pending: { c_code: { task: '9.9', why: 'not built' } },
  };
  const run = (codes: string[], traced: string[], list: CodesFile, results: SuiteResult[] | null) =>
    codeItems(
      codes,
      new Set(traced),
      list,
      results && new Map(results.map((r) => [r.file, r])),
      '1.71',
    );

  it('reads the codes of responses, a bundle import skip counts included, and not the requests', () => {
    const t = trace({ results: [{ code: 'a_code' }], skipped: { b_code: 1 } });
    t.steps[0]!.request.json = { code: 'z_code' };
    expect([...tracedCodes([t])].sort()).toEqual(['a_code', 'b_code']);
  });

  it('is met when a trace or a passing test that names it holds each, with the pending ones apart', () => {
    const items = run(['a_code', 'b_code', 'c_code'], ['a_code'], file, [
      suite('engine/x.test.ts', ['a 409 b_code']),
    ]);
    expect(items.map((i) => [i.status, i.owner])).toEqual([
      ['met', expect.anything()],
      ['pending', '9.9'],
    ]);
    expect(items[0]!.line).toContain('1 of 3 produced by a trace, 1 by a named engine test');
  });

  it('is pending for a code with neither, and without the suites', () => {
    const none = run(['a_code', 'd_code'], ['a_code'], { tests: {}, pending: {} }, []);
    expect(none[0]).toMatchObject({ status: 'pending' });
    expect(none[0]!.detail).toEqual(['no trace and no check: d_code']);
    expect(run(['b_code', 'c_code'], [], file, null)[0]).toMatchObject({ status: 'pending' });
  });

  it.each([
    ['no title names it', [suite('engine/x.test.ts', ['a 409 ab_code'])]],
    ['the test failed', [suite('engine/x.test.ts', ['b_code'], 1)]],
    ['the test did not run', []],
  ])('fails when %s', (_why, results) => {
    expect(run(['b_code', 'c_code'], [], file, results)[0]!.status).toBe('failed');
  });

  it('fails on an entry a trace now produces, and on one for no code', () => {
    const stale = run(['c_code'], ['c_code'], { tests: {}, pending: file.pending }, []);
    expect(stale[0]).toMatchObject({ status: 'failed' });
    const unknown = run([], [], { tests: {}, pending: file.pending }, []);
    expect(unknown[0]!.detail).toEqual(['c_code: codes.json lists no such code']);
  });
});

describe('steps.json against the recorded step names', () => {
  const repo = () =>
    temp({
      'data/cases.json': JSON.stringify({ cases: [{ id: 'c1' }, { id: 'c2' }] }),
      'data/manifest.json': JSON.stringify({ steps: { s_a: {}, s_b: {} } }),
      'tests/golden.test.ts': "read(path.join(root, 'data', 'cases.json'));",
      'tests/other.test.ts': "read('data/manifest.json');",
      'tests/order.test.ts': '',
    });
  const base: StepsFile = {
    suites: {
      'data/cases.json': ['tests/golden.test.ts'],
      'data/manifest.json': ['tests/other.test.ts'],
    },
    order: { data: 'data/order.json', test: 'tests/order.test.ts' },
    steps: {
      one: { goldens: [{ data: 'data/cases.json', id: 'c1' }] },
      two: {
        goldens: [
          { data: 'data/manifest.json', key: 'steps', id: 's_a' },
          { test: 'tests/other.test.ts' },
        ],
      },
      three: { exempt: 'not reachable' },
    },
  };

  it('accepts a complete map and collects the files to run', () => {
    const c = checkSteps(base, ['one', 'two', 'three'], repo());
    expect(c).toMatchObject({
      missing: [],
      unknown: [],
      problems: [],
      covered: 2,
      exempt: ['three'],
    });
    expect(c.files).toEqual(['tests/golden.test.ts', 'tests/order.test.ts', 'tests/other.test.ts']);
    expect(stepItems(c, 3)[0]).toMatchObject({ status: 'met' });
    expect(stepItems(c, 3)[0]!.line).toContain('2 of 3');
  });

  it('names a step the pipeline builds with no golden, and one it does not build', () => {
    const c = checkSteps(base, ['one', 'two', 'three', 'four'], repo());
    expect(c.missing).toEqual(['four']);
    const d = checkSteps(base, ['one', 'two'], repo());
    expect(d.unknown).toEqual(['three']);
    expect(stepItems(c, 4)[0]).toMatchObject({ status: 'failed' });
    expect(stepItems(c, 4)[0]!.detail![0]).toContain('no golden covers it');
  });

  it('refuses a case, a data file, a suite or a test that is not there, and an empty or reasonless entry', () => {
    const bad: StepsFile = {
      suites: { 'data/cases.json': ['tests/gone.test.ts'], 'data/manifest.json': [] },
      order: { data: 'data/order.json', test: 'tests/missing-order.test.ts' },
      steps: {
        a: { goldens: [{ data: 'data/cases.json', id: 'nope' }] },
        b: { goldens: [{ data: 'data/missing.json', id: 'c1' }] },
        c: { goldens: [{ test: 'tests/missing.test.ts' }] },
        d: { goldens: [] },
        e: { exempt: '  ' },
        f: { goldens: [{ data: 'data/manifest.json', key: 'steps', id: 's_b' }] },
      },
    };
    const c = checkSteps(bad, Object.keys(bad.steps), repo());
    expect(c.covered).toBe(0);
    expect(c.problems.join('\n')).toMatch(
      /order test .* does not exist[\s\S]*a: nope is not in[\s\S]*a: suite tests\/gone\.test\.ts does not exist[\s\S]*b: data data\/missing\.json does not exist[\s\S]*c: test tests\/missing\.test\.ts does not exist[\s\S]*d: no golden listed[\s\S]*e: an exemption needs a reason[\s\S]*f: no suite runs data\/manifest\.json/,
    );
  });

  it('reads ids from a list of strings and from a list of objects', () => {
    const r = temp({
      'd/list.json': JSON.stringify(['x', 'y']),
      't/s.test.ts': "read('d', 'list.json');",
      't/o.test.ts': '',
    });
    const file: StepsFile = {
      suites: { 'd/list.json': ['t/s.test.ts'] },
      order: { data: 'd/order.json', test: 't/o.test.ts' },
      steps: { a: { goldens: [{ data: 'd/list.json', id: 'y' }] } },
    };
    expect(checkSteps(file, ['a'], r).covered).toBe(1);
    fs.writeFileSync(path.join(r, 'd/list.json'), JSON.stringify('nonsense'));
    expect(checkSteps(file, ['a'], r).covered).toBe(0);
  });
});

describe('running suites', () => {
  /** A stand-in for vitest: writes the JSON report `runSuites` asks for. */
  const fake = (body: string) => {
    const dir = temp({
      'fake-vitest.mjs': `import fs from 'node:fs';
const out = process.argv.find((a) => a.startsWith('--outputFile=')).slice(13);
const files = process.argv.slice(3).filter((a) => !a.startsWith('--'));
${body}`,
    });
    return path.join(dir, 'fake-vitest.mjs');
  };

  it('reads passed, failed and skipped per file, by absolute name', () => {
    const repo = temp({ 'engine/x.test.ts': '', 'engine/y.test.ts': '', 'engine/z.test.ts': '' });
    const vitest = fake(`fs.writeFileSync(out, JSON.stringify({ testResults: [
      { name: process.cwd() + '/x.test.ts', assertionResults: [{ title: 'a', status: 'passed' }, { title: 'b', status: 'passed' }] },
      { name: process.cwd() + '/y.test.ts', assertionResults: [{ title: 'a', status: 'failed', fullName: 'y a' }, { title: 'b', status: 'skipped' }] },
    ] }));`);
    const results = runSuites(['engine/x.test.ts', 'engine/y.test.ts', 'engine/z.test.ts'], repo, {
      vitest,
    });
    expect(results[0]).toMatchObject({ passed: 2, failed: 0, skipped: 0 });
    expect(results[1]).toMatchObject({ passed: 0, failed: 1, skipped: 1, failures: ['y a'] });
    expect(results[2]!.error).toContain('no result');
    const items = suiteItems(results);
    expect(items[0]).toMatchObject({ status: 'failed' });
    expect(items[0]!.line).toContain('1 of 3 files pass, 3 tests run');
    expect(items[0]!.detail!.join('\n')).toContain('y.test.ts: 1 failed, 1 skipped (y a)');
  });

  it('fails a file that ran no test, and reports no report at all', () => {
    const repo = temp({ 'engine/x.test.ts': '' });
    const empty = fake(
      `fs.writeFileSync(out, JSON.stringify({ testResults: [{ name: process.cwd() + '/x.test.ts', assertionResults: [] }] }));`,
    );
    expect(
      suiteItems(runSuites(['engine/x.test.ts'], repo, { vitest: empty }))[0]!.detail![0],
    ).toContain('ran no test');
    const none = fake('process.exit(3);');
    const r = runSuites(['engine/x.test.ts'], repo, { vitest: none });
    expect(r[0]!.error).toContain('exit 3');
    expect(
      suiteItems([
        { file: 'f', passed: 4, failed: 0, skipped: 0, failures: [], passedTitles: [] },
      ])[0]!.status,
    ).toBe('met');
  });
});

describe('the Playwright items', () => {
  const repo = (
    wired: boolean,
    specs: Record<string, string> = { 'a.spec.ts': "test('x', () => {});\n" },
  ) =>
    temp({
      ...Object.fromEntries(Object.entries(specs).map(([k, v]) => [`e2e/${k}`, v])),
      'e2e/stack/start.mjs': wired ? 'engineCommand(dir)' : '',
      'e2e/helpers/account.ts': wired ? "run('reset-account.mjs')" : '',
      'scripts/run-e2e.sh': wired ? 'make -s test-e2e' : '',
    });

  it('reports the runner wired, the size from --list when known, and the run as pending', () => {
    const items = playwrightItems(repo(true), { tests: 159, files: 23 });
    expect(items.map((i) => i.status)).toEqual(['met', 'met', 'pending']);
    expect(items[1]!.line).toContain('159 tests in 23 files');
    expect(items[2]!.line).toContain('all 159 tests');
    expect(items[2]!.owner).toBe('run by hand');
  });

  it('counts the literal tests without e2e installed, and fails a skipped spec or a runner missing a part', () => {
    const items = playwrightItems(
      repo(false, {
        'a.spec.ts': "test('a', () => {});\n  test('b', () => {});\ntest.skip('c', () => {});\n",
      }),
      null,
    );
    expect(items[0]!.status).toBe('failed');
    expect(items[0]!.detail).toHaveLength(3);
    expect(items[1]).toMatchObject({ status: 'failed' });
    expect(items[1]!.line).toContain('2 literal test() calls');
  });

  it.each([
    ['a test', "test.skip('c', () => {});\n"],
    ['a block', "test.describe.fixme('c', () => {});\n"],
  ])('fails %s skipped in a spec of a module’s folder, whatever --list counts', (_what, text) => {
    const specs = {
      'a.spec.ts': "test('a', () => {});\n",
      'extra/module.ts': '',
      'extra/b.spec.ts': text,
    };
    const size = playwrightItems(repo(true, specs), { tests: 2, files: 2 })[1]!;
    expect(size.status).toBe('failed');
    expect(size.line).toContain('1 skipped or fixme');
  });

  it('asks Playwright itself when e2e is installed, and falls back when it says nothing usable', () => {
    const r = repo(true);
    const bin = path.join(
      r,
      'e2e',
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'playwright.cmd' : 'playwright',
    );
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    if (process.platform === 'win32') {
      fs.writeFileSync(bin, '@echo off\r\necho Total: 12 tests in 3 files\r\n');
    } else {
      fs.writeFileSync(bin, '#!/bin/sh\necho "Total: 12 tests in 3 files"\n');
      fs.chmodSync(bin, 0o755);
    }
    expect(playwrightItems(r)[1]!.line).toContain('12 tests in 3 files');
    if (process.platform !== 'win32') {
      fs.writeFileSync(bin, '#!/bin/sh\necho nothing\n');
      expect(playwrightItems(r)[1]!.line).toContain('literal test() calls');
    }
  });
});

describe('the text and the exit code', () => {
  const report = (...items: Item[]): Report => ({
    target: 'ts',
    criteria: [{ id: 1, title: 'traces', items }],
  });

  it('prints each item with its mark, its owner and its details', () => {
    const text = formatFullReport(
      report(
        { line: 'a thing', status: 'met' },
        { line: 'another', status: 'pending', owner: '1.64', detail: ['one', ''] },
        { line: 'broken', status: 'failed' },
      ),
    );
    expect(text).toContain('Criterion 1: traces: FAILED');
    expect(text).toContain('ok      a thing');
    expect(text).toContain('PENDING another\n          owner: 1.64\n          one');
    expect(text).toContain('Summary: 0 met, 0 pending, 1 failed of 1 criteria');
  });

  it('exits 1 on a failure, and on anything pending only with strict', () => {
    const pending = report({ line: 'x', status: 'pending' });
    expect(reportExit(pending, false)).toBe(0);
    expect(reportExit(pending, true)).toBe(1);
    expect(reportExit(report({ line: 'x', status: 'failed' }), false)).toBe(1);
    expect(reportExit(report({ line: 'x', status: 'met' }), true)).toBe(0);
  });
});
