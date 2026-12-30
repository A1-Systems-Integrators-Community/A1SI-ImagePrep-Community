// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The node:sqlite gate: N processes write and read one database file for a while; zero
// "database is locked" is the pass. Runs on the pinned Node on any OS:
//   node packages/db/gate/run.mjs [--seconds 300] [--workers 2] [--mode IMMEDIATE|DEFERRED] [--json file]
// Exit 0 on a pass, 1 on a failure. DEFERRED is the negative control: it must fail, which shows the gate can.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { buildSync } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) args.set(process.argv[i], process.argv[i + 1]);
const seconds = Number(args.get('--seconds') ?? 300);
const workers = Number(args.get('--workers') ?? 2);
const mode = args.get('--mode') ?? 'IMMEDIATE';
const jsonOut = args.get('--json');

const dir = mkdtempSync(join(tmpdir(), 'imageprep-gate-'));
const bundle = join(dir, 'worker.mjs');
buildSync({
  entryPoints: [join(here, 'worker.ts')],
  outfile: bundle,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['node:*'],
});
const dbPath = join(dir, 'gate.sqlite3');

const run = (argv) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, [bundle, ...argv], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => resolve({ code, out, err }));
  });

const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : 0;
};

const failures = [];
let report = {};
try {
  const init = await run(['init', dbPath, '0', mode, 'init']);
  if (init.code !== 0) throw new Error(`init failed: ${init.err}`);
  const started = Date.now();
  const results = await Promise.all(
    Array.from({ length: workers }, (_, i) => run(['run', dbPath, String(seconds), mode, `w${i}`])),
  );
  const summaries = [];
  for (const r of results) {
    if (r.code !== 0) failures.push(`a worker exited ${r.code}: ${r.err.trim()}`);
    else summaries.push(JSON.parse(r.out));
  }
  const sum = (key) => summaries.reduce((n, s) => n + s[key], 0);
  const all = (key) => summaries.flatMap((s) => s[key]);
  const check = new DatabaseSync(dbPath);
  const integrity = check.prepare('pragma integrity_check').get().integrity_check;
  const fkViolations = check.prepare('pragma foreign_key_check').all().length;
  const pending = check
    .prepare("select count(*) as n from taskqueue_queuedtask where status = 'pending'")
    .get().n;
  const running = check
    .prepare("select count(*) as n from taskqueue_queuedtask where status = 'running'")
    .get().n;
  check.close();
  report = {
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    mode,
    workers,
    seconds,
    elapsedSeconds: (Date.now() - started) / 1000,
    completed: sum('completed'),
    locked: sum('locked'),
    otherErrors: all('otherErrors'),
    unfinished: sum('unfinished'),
    pendingLeft: pending,
    runningLeft: running,
    writeMs: {
      p50: percentile(all('writeMs'), 0.5),
      p99: percentile(all('writeMs'), 0.99),
      max: Math.max(0, ...all('writeMs')),
    },
    readMs: {
      p50: percentile(all('readMs'), 0.5),
      p99: percentile(all('readMs'), 0.99),
      max: Math.max(0, ...all('readMs')),
    },
    integrity,
    foreignKeyViolations: fkViolations,
  };
  if (report.locked > 0) failures.push(`${report.locked} "database is locked"`);
  if (report.otherErrors.length > 0)
    failures.push(`errors: ${report.otherErrors.slice(0, 3).join('; ')}`);
  if (report.completed === 0) failures.push('no job completed');
  if (report.unfinished > 0 || report.runningLeft > 0) failures.push('a job was left unfinished');
  if (integrity !== 'ok') failures.push(`integrity_check: ${integrity}`);
  if (fkViolations > 0) failures.push(`${fkViolations} foreign key violations`);
} catch (error) {
  failures.push(String(error));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

report.failures = failures;
const text = JSON.stringify(report, null, 2);
if (jsonOut) writeFileSync(jsonOut, `${text}\n`);
console.log(text);
process.exit(failures.length ? 1 : 0);
