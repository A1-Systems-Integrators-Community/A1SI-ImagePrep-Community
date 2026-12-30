// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Ties the workspace to the design's dependency graph (engine/graph.json):
//  - every directory under packages/ is in the graph, and the other way round;
//  - each package.json's @imageprep dependencies equal the graph's (devDependencies: only testkit, and only
//    for packages that are not dev-only);
//  - each tsconfig.json's project references equal the dependencies, and the root tsconfig.json lists every package;
//  - no source or test file imports by a relative path that leaves its own package, but for a test's `test/machine.mjs` (what
//    the computer gives a test run), which no source may read;
//  - a module (tools/modules.mjs) is in a graph of its own (`graph.json` in the folder that holds it), and no other package
//    depends on one.
// Run as a command it first rewrites the modules' generated files. Exported for the test; run as
// `node tools/check-graph.mjs` (npm run graph).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { packageRoots, workspacePackages, write as writeModules } from './modules.mjs';

const engineRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const scoped = (names) => names.filter((n) => n.startsWith('@imageprep/')).map((n) => n.slice(11));
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

function sourceFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory())
      return e.name === 'node_modules' || e.name === 'dist' ? [] : sourceFiles(p);
    return /\.(m?ts|m?js)$/.test(e.name) ? [p] : [];
  });
}

function findCycle(graph) {
  const state = {};
  const visit = (n, trail) => {
    if (state[n] === 'done') return null;
    if (state[n] === 'open') return [...trail, n].join(' -> ');
    state[n] = 'open';
    for (const d of graph[n].deps) {
      const c = visit(d, [...trail, n]);
      if (c) return c;
    }
    state[n] = 'done';
    return null;
  };
  for (const n of Object.keys(graph)) {
    const c = visit(n, []);
    if (c) return c;
  }
  return null;
}

/** The design's graph: `graph.json`, plus each module folder's own. */
export function readGraph(root = engineRoot) {
  const files = [
    path.join(root, 'graph.json'),
    ...packageRoots(root)
      .slice(1)
      .map((from) => path.join(root, from, 'graph.json'))
      .filter((file) => fs.existsSync(file)),
  ];
  return Object.assign({}, ...files.map((file) => read(file).packages));
}

/** Returns the list of problems (empty when the workspace matches the design). */
export function checkGraph(root = engineRoot) {
  const problems = [];
  const graph = readGraph(root);
  const found = workspacePackages(root);
  const dirs = found.map((p) => p.name);
  const own = Object.keys(read(path.join(root, 'graph.json')).packages);
  const modules = new Set(found.filter((p) => p.from !== 'packages').map((p) => p.name));

  for (const from of packageRoots(root)) {
    const dir = path.join(root, from);
    if (!fs.existsSync(dir)) continue;
    for (const d of fs.readdirSync(dir, { withFileTypes: true }))
      if (d.isDirectory() && !graph[d.name])
        problems.push(`${from}/${d.name} is not in graph.json (the design)`);
  }
  for (const { name, from } of found) {
    if (graph[name] && modules.has(name) === own.includes(name))
      problems.push(`${name}: belongs in the graph.json of its own folder (${from})`);
  }
  for (const n of Object.keys(graph))
    if (!dirs.includes(n)) problems.push(`graph.json lists ${n}: no package of that name`);
  for (const n of own)
    for (const d of graph[n]?.deps ?? [])
      if (!own.includes(d)) problems.push(`graph.json: package ${n} depends on the module ${d}`);
  for (const [n, g] of Object.entries(graph)) {
    if (!['building', 'ready'].includes(g.status))
      problems.push(`graph.json: ${n} has status "${g.status}" (building or ready)`);
    for (const d of g.deps)
      if (!graph[d]) problems.push(`graph.json: ${n} depends on unknown ${d}`);
  }
  const cycle = findCycle(graph);
  if (cycle) problems.push(`graph.json has a cycle: ${cycle}`);

  const rootRefs = scoped(
    read(path.join(root, 'tsconfig.json')).references.map(
      (r) => `@imageprep/${path.basename(r.path)}`,
    ),
  );
  if (!same(rootRefs, own)) problems.push('tsconfig.json references differ from graph.json');

  for (const { name: n, dir } of found.filter((p) => graph[p.name])) {
    const pkg = read(path.join(dir, 'package.json'));
    const want = graph[n].deps;
    if (pkg.name !== `@imageprep/${n}`) problems.push(`${n}: package name is ${pkg.name}`);
    if (!same(scoped(Object.keys(pkg.dependencies ?? {})), want))
      problems.push(
        `${n}: package.json dependencies differ from graph.json (${want.join(', ') || 'none'})`,
      );
    const dev = scoped(Object.keys(pkg.devDependencies ?? {}));
    // a module's tests run it inside the engine (up to the composed app), so they may use any package of its
    const allowed = modules.has(n) ? own : ['testkit'];
    if (dev.some((d) => !allowed.includes(d)) || (graph[n].dev && dev.length))
      problems.push(
        `${n}: devDependencies may name only ${modules.has(n) ? "the engine's packages" : 'testkit, and not on a dev-only package'}`,
      );
    // a module has no tsconfig of its own: the sidecar's project compiles it
    if (!modules.has(n)) {
      const ts = read(path.join(dir, 'tsconfig.json'));
      const refs = scoped((ts.references ?? []).map((r) => `@imageprep/${path.basename(r.path)}`));
      if (!same(refs, want)) problems.push(`${n}: tsconfig references differ from graph.json`);
    }
    if (pkg.exports?.['.']?.default !== './src/index.ts')
      problems.push(`${n}: exports must be ./src/index.ts only`);

    const tests = path.join(dir, 'test') + path.sep;
    for (const file of [
      ...sourceFiles(path.join(dir, 'src')),
      ...sourceFiles(path.join(dir, 'test')),
    ]) {
      const text = fs.readFileSync(file, 'utf8');
      for (const m of text.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"](\.[^'"]*)['"]/g)) {
        const target = path.resolve(path.dirname(file), m[1]);
        if (target === path.join(root, 'test', 'machine.mjs') && file.startsWith(tests)) continue;
        if (target !== dir && !target.startsWith(dir + path.sep))
          problems.push(`${path.relative(root, file)}: relative import ${m[1]} leaves the package`);
      }
    }
  }
  return problems;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  writeModules(engineRoot);
  const problems = checkGraph();
  if (problems.length) {
    console.error(problems.map((p) => `graph: ${p}`).join('\n'));
    process.exit(1);
  }
  console.log('graph: packages, package.json, tsconfig references and imports match graph.json');
}
