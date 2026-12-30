// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What the computer gives a test run (`machine.mjs`): the figures, that they reach nothing but time, number and which of the
// large tests run, and that a test which does not run is said and counted (`not-run.mjs`).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { describeMachine, limit, machine, machineFor, type Computer } from './machine.mjs';
// @ts-expect-error plain JavaScript tooling, no declarations
import { compareNotRun, readList } from './not-run.mjs';

const engine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repo = path.resolve(engine, '..');
const GIB = 1024 ** 3;

describe('the parameters of a computer', () => {
  const of = (platform: NodeJS.Platform, arch: string, cores: number, gib: number) => {
    const m = machineFor({ platform, arch, cores, memory: gib * GIB });
    return [m.workers, m.slower, m.large, m.accelerator];
  };

  it.each([
    ['a Mac', of('darwin', 'arm64', 12, 16), [2, 1, true, 'coreml']],
    ['a Windows laptop', of('win32', 'x64', 8, 32), [2, 2, true, 'dml']],
    ['Linux on the same laptop', of('linux', 'x64', 8, 23.5), [4, 1, true, null]],
    ['a small Linux runner', of('linux', 'x64', 4, 15.6), [2, 2, true, null]],
    ['a Linux board with 6 cores', of('linux', 'arm64', 6, 7.4), [2, 2, true, null]],
    ['a slow one with little memory', of('linux', 'arm64', 4, 3.7), [1, 6, false, null]],
  ])('%s', (_name, found, expected) => {
    expect(found).toEqual(expected);
  });

  const mac: Computer = { platform: 'darwin', arch: 'arm64', cores: 12, memory: 16 * GIB };

  it('each has its variable, and an empty one says nothing', () => {
    const env = {
      IMAGEPREP_TEST_WORKERS: '6',
      IMAGEPREP_TEST_SLOWER: '2.5',
      IMAGEPREP_TEST_LARGE: 'no',
      IMAGEPREP_TEST_ACCELERATOR: 'none',
    };
    expect(machineFor(mac, env)).toMatchObject({
      workers: 6,
      slower: 2.5,
      large: false,
      accelerator: null,
    });
    const empty = Object.fromEntries(Object.keys(env).map((name) => [name, '']));
    expect(machineFor(mac, empty)).toEqual(machineFor(mac));
  });

  it.each([
    ['WORKERS', ['0', '1.5', '65', 'two']],
    // Less than 1 would be a stricter test than the one that was written; without an end a hang is never found
    ['SLOWER', ['0', '0.5', '21', '-1', 'Infinity', 'NaN']],
    ['LARGE', ['1', 'true', 'toString']],
    ['ACCELERATOR', ['cuda', 'cpu']],
  ])('refuses a %s that is none', (name, values) => {
    for (const value of values)
      expect(() => machineFor(mac, { [`IMAGEPREP_TEST_${name}`]: value }), value).toThrow(
        `IMAGEPREP_TEST_${name} cannot be "${value}"`,
      );
  });

  it('makes a time limit longer by the factor, in whole milliseconds, and says the figures in a line', () => {
    expect(limit(1000)).toBe(Math.round(1000 * machine.slower));
    expect(describeMachine(machineFor({ ...mac, platform: 'win32' }))).toBe(
      'win32: 2 test files at once, time limits x2, the large tests too, accelerator dml',
    );
  });
});

/** Every file below `folder` with one of the endings, but for what is installed or built. */
function below(folder: string, endings: RegExp): string[] {
  if (!fs.existsSync(folder)) return [];
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory())
      return ['node_modules', 'dist', 'coverage'].includes(entry.name) ? [] : below(full, endings);
    return endings.test(entry.name) ? [full] : [];
  });
}
const CODE = /\.(ts|tsx|mts|mjs|js)$/;
const packages = fs
  .readdirSync(engine, { withFileTypes: true })
  .filter((e) => e.isDirectory() && !['node_modules', 'coverage', 'test'].includes(e.name))
  .flatMap((e) =>
    fs.readdirSync(path.join(engine, e.name)).map((name) => path.join(engine, e.name, name)),
  );

describe('what the parameters may reach', () => {
  it('nothing that the app runs and nothing that holds a tolerance reads them', () => {
    const sources = [
      ...packages.flatMap((dir) => below(path.join(dir, 'src'), CODE)),
      ...packages.flatMap((dir) => below(path.join(dir, 'dev'), CODE)),
      ...below(path.join(repo, 'desktop', 'src'), CODE),
      ...below(path.join(repo, 'frontend', 'src'), CODE).filter((f) => !f.includes('__tests__')),
      ...below(path.join(engine, 'conformance'), /\.(json|ts)$/).filter(
        (f) => !/\.test\.ts$/.test(f),
      ),
    ];
    expect(sources.length).toBeGreaterThan(300);
    const reads = sources.filter((file) =>
      /IMAGEPREP_TEST_|test\/machine\.mjs/.test(fs.readFileSync(file, 'utf8')),
    );
    expect(reads.map((file) => path.relative(repo, file))).toEqual([]);
  });

  it('no test compares a result with one of them, but for the accelerator that has to be there', () => {
    const own = fileURLToPath(import.meta.url);
    const tests = [
      ...packages.flatMap((dir) => below(path.join(dir, 'test'), CODE)),
      ...below(path.join(engine, 'test'), CODE),
      ...below(path.join(engine, 'conformance', 'test'), CODE),
      ...below(path.join(repo, 'desktop', 'test'), CODE),
    ].filter((file) => file !== own);
    const users = tests.filter((f) => /machine\.mjs'/.test(fs.readFileSync(f, 'utf8')));
    expect(users.length).toBeGreaterThan(30);
    const wrong: string[] = [];
    for (const file of users) {
      const name = path.relative(repo, file);
      const text = fs.readFileSync(file, 'utf8');
      // `.toBeLessThan(limit(5))`, `.toBe(machine.slower)`: a matcher that takes one
      for (const [found] of text.matchAll(
        /\.to[A-Z]\w*\([^;]*?\b(?:limit\(|machine\.(?!accelerator)\w+)/g,
      )) {
        // the matcher's own brackets are closed before it: it is the test's time limit that follows
        const [open, close] = ['(', ')'].map((c) => found.split(c).length - 1);
        if (open! - (/limit\($/.test(found) ? 1 : 0) > close!) wrong.push(`${name}: ${found}`);
      }
      if (/machine\.accelerator/.test(text) && !/packages[\\/]upscale[\\/]test/.test(name))
        wrong.push(`${name}: the accelerator`);
      if (/machine\.(slower|workers)/.test(text)) wrong.push(`${name}: a figure by itself`);
    }
    expect(wrong).toEqual([]);
  });
});

describe('a run of tests, under any parameters', () => {
  fs.mkdirSync(path.join(engine, 'coverage'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(engine, 'coverage', 'machine-'));
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
  const url = (name: string) => JSON.stringify(path.join(engine, 'test', name));
  const HEAD = `import { expect, it } from 'vitest';\nimport { limit, machine } from ${url('machine.mjs')};\n`;
  const LARGE = "it.skipIf(!machine.large)('large', () => expect(1).toBe(1));\n";
  const LISTED = [{ file: 't.test.ts', test: 'large', on: 'small', why: 'it is large' }];

  /** Runs one test file with the parameters: what failed, whether the run did, and what it said. */
  function run(tests: string, list: unknown, env: Record<string, string>) {
    fs.writeFileSync(path.join(dir, 't.test.ts'), HEAD + tests);
    fs.writeFileSync(path.join(dir, 'not-run.json'), JSON.stringify(list));
    fs.writeFileSync(
      path.join(dir, 'vitest.config.mjs'),
      `import { machine } from ${url('machine.mjs')};\nexport default { test: { include: ['*.test.ts'], maxWorkers: machine.workers, globalSetup: [${url('not-run.mjs')}] } };\n`,
    );
    const out = path.join(dir, 'out.json');
    fs.rmSync(out, { force: true });
    const given = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !name.startsWith('IMAGEPREP_TEST_')),
    );
    const vitest = path.join(engine, 'node_modules', 'vitest', 'vitest.mjs');
    const ended = spawnSync(
      process.execPath,
      [
        ...[vitest, 'run', '--root', dir, '--config', path.join(dir, 'vitest.config.mjs')],
        ...['--reporter=json', `--outputFile=${out}`],
      ],
      { encoding: 'utf8', env: { ...given, ...env }, timeout: limit(60_000) },
    );
    const report = JSON.parse(fs.readFileSync(out, 'utf8')) as {
      testResults: { assertionResults: { title: string; status: string }[] }[];
    };
    const failed = report.testResults
      .flatMap((file) => file.assertionResults)
      .filter((test) => test.status === 'failed')
      .map((test) => test.title);
    return { failed, code: ended.status, said: ended.stdout + ended.stderr };
  }

  const SMALLEST = {
    IMAGEPREP_TEST_WORKERS: '1',
    IMAGEPREP_TEST_SLOWER: '20',
    IMAGEPREP_TEST_LARGE: 'no',
    IMAGEPREP_TEST_ACCELERATOR: 'none',
  };
  const LARGEST = {
    IMAGEPREP_TEST_WORKERS: '8',
    IMAGEPREP_TEST_SLOWER: '1',
    IMAGEPREP_TEST_LARGE: 'yes',
    IMAGEPREP_TEST_ACCELERATOR: 'dml',
  };

  it(
    'a wrong result fails, and so does a test that never ends',
    () => {
      const tests = `${LARGE}it('right', () => expect(1).toBe(1));
it('wrong', () => expect(1.01).toBeCloseTo(1, 3));
it('never ends', () => new Promise(() => {}), limit(100));
`;
      for (const env of [SMALLEST, LARGEST, {}]) {
        const { failed, code } = run(tests, LISTED, env);
        expect([failed, code]).toEqual([['wrong', 'never ends'], 1]);
      }
    },
    limit(120_000),
  );

  it(
    'a test that does not run is counted with its reason, and fails the run when the list says otherwise',
    () => {
      const small = run(LARGE, LISTED, SMALLEST);
      expect(small.code).toBe(0);
      expect(small.said).toContain('Not run on this computer: 1');
      expect(small.said).toContain('large: it is large');
      const large = run(LARGE, LISTED, LARGEST);
      expect([large.code, large.said.includes('Not run on this computer: 0')]).toEqual([0, true]);
      const unlisted = run(LARGE, [], SMALLEST);
      expect(unlisted.code).toBe(1);
      expect(unlisted.said).toContain('"large" did not run');
    },
    limit(120_000),
  );
});

describe('the list of tests that do not run', () => {
  const windows = machineFor({ platform: 'win32', arch: 'x64', cores: 8, memory: 32 * GIB });
  const linux = { ...machineFor({ platform: 'linux', arch: 'x64', cores: 8, memory: 32 * GIB }) };
  const list = [
    { file: 'a.test.ts', test: 'a pipe', on: 'win32', why: 'no pipes' },
    { file: 'a.test.ts', test: 'bits', on: ['win32', 'root'], why: 'no bits' },
  ];
  const ran = (skipped: string[], over: object = {}) => [
    {
      file: path.join('/x', 'a.test.ts'),
      failed: false,
      tests: ['a pipe', 'bits', 'c'].map((name) => ({ name, skipped: skipped.includes(name) })),
      ...over,
    },
  ];
  const compare = (files: unknown, m: unknown) => compareNotRun(files, m, () => list);

  it('takes exactly what it names, where it names it', () => {
    expect(compare(ran(['a pipe', 'bits']), windows)).toEqual({
      notRun: [
        { file: '/x/a.test.ts'.replaceAll('/', path.sep), name: 'a pipe', why: 'no pipes' },
        { file: '/x/a.test.ts'.replaceAll('/', path.sep), name: 'bits', why: 'no bits' },
      ],
      problems: [],
    });
    expect(compare(ran([]), linux).problems).toEqual([]);
    expect(compare(ran(['bits']), { ...linux, root: true }).problems).toEqual([]);
  });

  it('finds one more, one that ran after all, one that is not here, and one that is gone', () => {
    expect(compare(ran(['a pipe', 'bits', 'c']), windows).problems).toEqual([
      expect.stringContaining('"c" did not run'),
    ]);
    expect(compare(ran(['a pipe']), windows).problems).toEqual([
      expect.stringContaining('"bits" ran'),
    ]);
    expect(compare(ran(['a pipe']), linux).problems).toEqual([
      expect.stringContaining('"a pipe" did not run'),
    ]);
    const tests = [{ name: 'c', skipped: false }];
    expect(compare(ran([], { tests }), linux).problems).toEqual([
      expect.stringContaining('no test "a pipe"'),
      expect.stringContaining('no test "bits"'),
    ]);
  });

  it('says nothing about a file that failed as a whole: that is said already', () => {
    expect(compare(ran(['a pipe', 'bits', 'c'], { failed: true }), linux).problems).toEqual([]);
  });

  it('is sound in every folder that has one, and refuses an entry with no reason, place or file', () => {
    const lists = [
      ...packages.flatMap((dir) => below(path.join(dir, 'test'), /^not-run\.json$/)),
      ...below(path.join(repo, 'desktop', 'test'), /^not-run\.json$/),
    ];
    expect(lists.length).toBeGreaterThan(4);
    for (const file of lists) expect(readList(path.dirname(file)).length).toBeGreaterThan(0);
    const dir = fs.mkdtempSync(path.join(engine, 'coverage', 'list-'));
    try {
      expect(readList(dir)).toEqual([]);
      fs.writeFileSync(path.join(dir, 'a.test.ts'), '');
      for (const over of [
        { why: '' },
        { on: 'solaris' },
        { on: undefined },
        { file: 'b.test.ts' },
      ]) {
        fs.writeFileSync(path.join(dir, 'not-run.json'), JSON.stringify([{ ...list[0], ...over }]));
        expect(() => readList(dir), JSON.stringify(over)).toThrow('not-run.json');
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
