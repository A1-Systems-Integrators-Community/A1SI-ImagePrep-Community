// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Time and peak memory of the heavy work on one picture, at `--mp` megapixels: the runs of runs.mjs and of the modules.
//
//   node engine/test/perf/run.mjs [--mp 50 | --width W --height H] [--runs a,b] [--rss-limit-mib 2560] [--json out.json]
//
// Bundles what the runs use with esbuild (sharp stays external). Each runs in a process of its own (measure.mjs; a fresh RSS
// baseline: Node keeps freed pages, so a shared process would blame a run for its predecessors' memory). Exit status 1 when one
// peaks over the RSS limit (checked here as well as in the child), takes longer than its own limit, or exits non-zero or
// without a report.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { moduleFiles } from './module-files.mjs';
import * as own from './runs.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const engine = path.resolve(here, '../..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};

const sources = [
  { file: path.join(here, 'runs.mjs'), exports: own },
  ...(await moduleFiles('runs.mjs')),
];
/** name -> the file that has it. */
const known = new Map(
  sources.flatMap(({ file, exports }) => Object.keys(exports.runs).map((name) => [name, file])),
);
const wanted = opt('runs', '') ? opt('runs', '').split(',') : [...known.keys()];
for (const name of wanted)
  if (!known.has(name)) throw new Error(`no run ${name}: ${[...known.keys()].join(', ')}`);

// inside node_modules so the bundle resolves sharp the way a package does (ESM ignores NODE_PATH)
const cache = path.join(engine, 'node_modules/.cache/imageprep-perf');
mkdirSync(cache, { recursive: true });
const bundle = path.join(cache, 'runs-lib.mjs');
await build({
  stdin: {
    contents: [...new Set(sources.flatMap(({ exports }) => exports.bundle))].join('\n'),
    resolveDir: engine,
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['sharp', 'onnxruntime-node', 'better-sqlite3'],
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
  },
  outfile: bundle,
  logLevel: 'error',
});

const passThrough = ['mp', 'width', 'height', 'rss-limit-mib'].flatMap((n) =>
  opt(n, '') ? [`--${n}`, opt(n, '')] : [],
);
const rssLimit = Number(opt('rss-limit-mib', '2560'));
const json = path.join(cache, 'one.json');

const rows = [];
const failures = [];
for (const name of wanted) {
  // a fresh report each time: a child that dies before writing must not be read as the previous run's report
  rmSync(json, { force: true });
  const child = spawnSync(
    process.execPath,
    [
      '--expose-gc',
      path.join(here, 'measure.mjs'),
      ...['--bundle', bundle, '--from', known.get(name), '--run', name, '--json', json],
      ...passThrough,
    ],
    { stdio: 'inherit' },
  );
  if (!existsSync(json)) {
    failures.push(`${name}: exited ${child.signal ?? child.status} with no report`);
    continue;
  }
  const { failures: said, ...row } = JSON.parse(readFileSync(json, 'utf8'));
  rows.push(row);
  failures.push(...said);
  // the limits are checked here too, so a child that under-reports its own failures cannot pass
  if (said.length === 0 && child.status !== 0) failures.push(`${name}: exited ${child.status}`);
  if (said.length === 0 && row.peakMiB > rssLimit)
    failures.push(`${name} peaks at ${row.peakMiB} MiB, over ${rssLimit}`);
}
rmSync(json, { force: true });

console.log(`\nSUMMARY (${rows[0]?.megapixels ?? 0} MP)`);
for (const { run, seconds, peakMiB } of rows)
  console.log(
    `${run.padEnd(26)} ${String(seconds).padStart(6)} s   peak ${String(peakMiB).padStart(5)} MiB`,
  );
console.log(failures.length ? `FAIL: ${failures.join('; ')}` : 'OK');
if (opt('json', ''))
  writeFileSync(
    opt('json', ''),
    JSON.stringify({ node: process.version, rows, failures }, null, 1) + '\n',
  );
process.exit(failures.length ? 1 : 0);
