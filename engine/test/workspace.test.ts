// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript tooling, no declarations
import { checkGraph } from '../tools/check-graph.mjs';
// @ts-expect-error plain JavaScript tooling, no declarations
import { evaluate, linesByPackage } from '../tools/coverage-gate.mjs';

const engine = path.resolve(import.meta.dirname, '..');

describe('the workspace matches the design (graph.json)', () => {
  it('has no problems', () => {
    expect(checkGraph(engine)).toEqual([]);
  });

  it('refuses an undeclared dependency, a stray package and a relative import out of a package', () => {
    const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-graph-'));
    fs.cpSync(engine, copy, {
      recursive: true,
      filter: (src) => !/node_modules|coverage|dist/.test(src),
    });
    const db = path.join(copy, 'packages', 'db');
    const pkg = JSON.parse(fs.readFileSync(path.join(db, 'package.json'), 'utf8'));
    pkg.dependencies['@imageprep/pixels'] = '*';
    fs.writeFileSync(path.join(db, 'package.json'), JSON.stringify(pkg));
    fs.writeFileSync(
      path.join(db, 'src', 'bad.ts'),
      "import x from '../../pixels/src/index.js';\n",
    );
    // what a test run takes from its computer is for the tests, never for what the app runs
    const machine = "import { limit } from '../../../test/machine.mjs';\n";
    fs.writeFileSync(path.join(db, 'src', 'worse.ts'), machine);
    fs.mkdirSync(path.join(db, 'test'), { recursive: true });
    fs.writeFileSync(path.join(db, 'test', 'fine.ts'), machine);
    fs.mkdirSync(path.join(copy, 'packages', 'stray'));
    const problems: string[] = checkGraph(copy);
    fs.rmSync(copy, { recursive: true, force: true });
    expect(problems.join('\n')).toMatch(/db: package.json dependencies differ/);
    expect(problems.join('\n')).toMatch(/bad.ts: relative import .* leaves the package/);
    expect(problems.join('\n')).toMatch(/worse.ts: relative import .* leaves the package/);
    expect(problems.join('\n')).not.toContain('fine.ts');
    expect(problems.join('\n')).toMatch(/packages\/stray is not in graph.json/);
  });
});

describe('the coverage gate', () => {
  const dir = '/e/packages';
  const file = (name: string, hits: number[]) => ({
    [`${dir}/${name}/src/a.ts`]: {
      statementMap: Object.fromEntries(hits.map((_, i) => [String(i), { start: { line: i + 1 } }])),
      s: Object.fromEntries(hits.map((n, i) => [String(i), n])),
    },
  });
  const graph = {
    a: { status: 'building' },
    b: { status: 'ready' },
    c: { status: 'building' },
  };

  it('counts lines per package and ignores files outside src', () => {
    const cov = {
      ...file('a', [1, 0]),
      '/e/other/src/x.ts': file('a', [1])[`${dir}/a/src/a.ts`],
    };
    expect(linesByPackage(cov, dir)).toEqual({ a: { total: 2, covered: 1 } });
  });

  it('reports an empty package as empty, never as 100%, and gates the others by status', () => {
    const cov = {
      ...file('a', [1, 1, 1, 1, 1, 1, 1, 1, 1, 0]),
      ...file('b', [1, 1, 1, 1, 1, 1, 1, 1, 1, 0]),
    };
    const { report, failures } = evaluate(cov, graph, dir);
    expect(report).toContain('c: empty (no executable lines; not counted)');
    expect(report.join('\n')).toMatch(/a: 90.0% of 10 lines \(gate 90%, building\)/);
    expect(failures).toEqual(['b: 90.0% is below 95%']);
  });

  it('fails a package with source and no coverage entry, an unknown status, and passes an empty one', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-src-'));
    fs.mkdirSync(path.join(root, 'a', 'src'), { recursive: true });
    fs.mkdirSync(path.join(root, 'e', 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'a', 'src', 'x.ts'), 'export const x = 1;\n');
    fs.writeFileSync(path.join(root, 'e', 'src', 'index.ts'), '// nothing yet\nexport {};\n');
    const { report, failures } = evaluate(
      {},
      { a: { status: 'building' }, e: { status: 'building' }, z: { status: 'bulding' } },
      root,
    );
    fs.rmSync(root, { recursive: true, force: true });
    expect(failures).toEqual([
      'a: has source but no coverage entry (outside the coverage include?)',
      'z: status "bulding" is neither building nor ready',
    ]);
    expect(report).toEqual(['e: empty (no executable lines; not counted)']);
  });

  it('with a real Vitest 5 run, `all: true` lists an untested file at 0% and the gate fails it', () => {
    fs.mkdirSync(path.join(engine, 'coverage'), { recursive: true });
    const dir = fs.mkdtempSync(path.join(engine, 'coverage', 'fixture-'));
    try {
      fs.mkdirSync(path.join(dir, 'packages', 'a', 'src'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'packages', 'b', 'src'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'test'));
      fs.writeFileSync(
        path.join(dir, 'packages', 'a', 'src', 'untested.ts'),
        'export function f(x: number): number {\n  if (x) return 1;\n  return 2;\n}\n',
      );
      fs.writeFileSync(path.join(dir, 'packages', 'b', 'src', 'index.ts'), 'export {};\n');
      fs.writeFileSync(
        path.join(dir, 'test', 't.test.ts'),
        "import { expect, test } from 'vitest';\ntest('t', () => expect(1).toBe(1));\n",
      );
      fs.writeFileSync(
        path.join(dir, 'vitest.config.mjs'),
        `export default { test: { include: ['test/**/*.test.ts'], coverage: { provider: 'v8',
          include: ['packages/*/src/**/*.ts'], all: true, reporter: ['json'], reportsDirectory: 'cov' } } };\n`,
      );
      execFileSync(
        process.execPath,
        [
          path.join(engine, 'node_modules', 'vitest', 'vitest.mjs'),
          'run',
          '--coverage',
          '--root',
          dir,
          '--config',
          path.join(dir, 'vitest.config.mjs'),
        ],
        { stdio: 'pipe' },
      );
      const cov = JSON.parse(fs.readFileSync(path.join(dir, 'cov', 'coverage-final.json'), 'utf8'));
      expect(
        Object.keys(cov)
          .map((f) => path.basename(f))
          .sort(),
      ).toContain('untested.ts');
      const graph = { a: { status: 'building' }, b: { status: 'building' } };
      const { report, failures } = evaluate(cov, graph, path.join(dir, 'packages'));
      expect(failures).toEqual(['a: 0.0% is below 90%']);
      expect(report.join('\n')).toMatch(/b: empty/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('counts a package no test loads as 0%', () => {
    const { failures } = evaluate(file('a', [0, 0]), graph, dir);
    expect(failures).toEqual(['a: 0.0% is below 90%']);
  });
});
