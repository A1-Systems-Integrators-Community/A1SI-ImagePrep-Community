// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The coverage gate, per package, from coverage/coverage-final.json (vitest --coverage, `all: true`, so a source file
// no test loads counts as 0%). A package gates at 90% lines while `building` and 95% once `ready` (graph.json).
// A package with no executable lines is reported "empty" and never counted as 100%; a package that gains code is
// gated from that commit on, with nothing to switch on.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readGraph } from './check-graph.mjs';
import { packageRoots } from './modules.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const THRESHOLD = { building: 90, ready: 95 };

/** Lines per package: { name: { total, covered } } from an istanbul coverage-final map. `packagesDirs`: the folders
 * that hold packages. */
export function linesByPackage(coverage, packagesDirs) {
  const out = {};
  for (const [file, data] of Object.entries(coverage)) {
    const rel = [packagesDirs]
      .flat()
      .map((dir) => path.relative(dir, file).split(path.sep))
      .find((parts) => parts[0] !== '..');
    if (!rel || rel[1] !== 'src') continue;
    const lines = new Set(Object.values(data.statementMap).map((s) => s.start.line));
    const hit = new Set(
      Object.entries(data.s)
        .filter(([, n]) => n > 0)
        .map(([id]) => data.statementMap[id].start.line),
    );
    const pkg = (out[rel[0]] ??= { total: 0, covered: 0 });
    pkg.total += lines.size;
    pkg.covered += [...lines].filter((l) => hit.has(l)).length;
  }
  return out;
}

/** True when the package's src/ holds a .ts file with more than comments and `export {}`. */
export function hasCode(packagesDirs, name) {
  const walk = (dir) =>
    fs.existsSync(dir)
      ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
          const p = path.join(dir, e.name);
          return e.isDirectory() ? walk(p) : e.name.endsWith('.ts') ? [p] : [];
        })
      : [];
  return [packagesDirs]
    .flat()
    .flatMap((dir) => walk(path.join(dir, name, 'src')))
    .some(
      (f) =>
        fs
          .readFileSync(f, 'utf8')
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/.*$/gm, '')
          .replace(/export\s*\{\s*\};?/g, '')
          .trim() !== '',
    );
}

/** Evaluates the gate. Returns { report: string[], failures: string[] }. */
export function evaluate(coverage, graph, packagesDirs) {
  const lines = linesByPackage(coverage, packagesDirs);
  const report = [];
  const failures = [];
  for (const [name, g] of Object.entries(graph)) {
    const need = THRESHOLD[g.status];
    if (need === undefined) {
      failures.push(`${name}: status "${g.status}" is neither building nor ready`);
      continue;
    }
    const l = lines[name];
    if (!l && hasCode(packagesDirs, name)) {
      // `all: true` lists every src file, so source with no entry means coverage never saw the package.
      failures.push(`${name}: has source but no coverage entry (outside the coverage include?)`);
      continue;
    }
    if (!l || l.total === 0) {
      report.push(`${name}: empty (no executable lines; not counted)`);
      continue;
    }
    const pct = (100 * l.covered) / l.total;
    report.push(`${name}: ${pct.toFixed(1)}% of ${l.total} lines (gate ${need}%, ${g.status})`);
    if (pct < need) failures.push(`${name}: ${pct.toFixed(1)}% is below ${need}%`);
  }
  return { report, failures };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = path.join(root, 'coverage', 'coverage-final.json');
  if (!fs.existsSync(file)) {
    console.error(
      'coverage-gate: no coverage/coverage-final.json (run vitest with --coverage first)',
    );
    process.exit(1);
  }
  const { report, failures } = evaluate(
    JSON.parse(fs.readFileSync(file, 'utf8')),
    readGraph(root),
    packageRoots(root).map((from) => path.join(root, from)),
  );
  console.log(report.map((r) => `coverage: ${r}`).join('\n'));
  if (failures.length) {
    console.error(failures.map((f) => `coverage: FAIL ${f}`).join('\n'));
    process.exit(1);
  }
}
