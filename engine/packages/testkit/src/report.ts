// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The conformance report (`make engine-conformance`): conformance criteria 1 to 4 (docs/reference/testing.md,
// "Conformance classes"), each with what passes, what is pending and which task owns each pending item. A criterion is
// only ever "met" for what was run and counted here: every line says how many, and a suite that ran nothing is a
// failure, not a pass.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packageFolders } from './store.js';
import type { ReplayReport, Trace } from './trace.js';

export type Status = 'met' | 'pending' | 'failed';

export interface Item {
  /** One line: what was checked, with its count. */
  line: string;
  status: Status;
  /** For `pending`: the task that owns it. */
  owner?: string;
  detail?: string[];
}

export interface Criterion {
  id: 1 | 2 | 3 | 4;
  title: string;
  items: Item[];
}

export interface Report {
  target: string;
  criteria: Criterion[];
}

/** `engine/conformance/owners.json`: who owns what the report still lists as pending. */
export interface Owners {
  /** Traces that fail until their routes exist: the task that builds them and the steps that fail today. */
  traces?: Record<string, { task: string; steps: string[] }>;
  /** Who owns what no trace entry does (a code with no trace and no check). */
  conformance: string;
}

export const statusOf = (items: readonly Item[]): Status =>
  items.some((i) => i.status === 'failed')
    ? 'failed'
    : items.some((i) => i.status === 'pending')
      ? 'pending'
      : 'met';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// -- coverage (criterion 2): read what `npm test` wrote -------------------------------------------------------------

interface IstanbulFile {
  statementMap: Record<string, { start: { line: number } }>;
  s: Record<string, number>;
}

/** Lines per package from `coverage/coverage-final.json`, as `tools/coverage-gate.mjs` counts them. */
export function coverageLines(
  coverage: Record<string, IstanbulFile>,
  packagesDirs: string | readonly string[],
): Record<string, { total: number; covered: number }> {
  const out: Record<string, { total: number; covered: number }> = {};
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
        .map(([id]) => data.statementMap[id]!.start.line),
    );
    const pkg = (out[rel[0]!] ??= { total: 0, covered: 0 });
    pkg.total += lines.size;
    pkg.covered += [...lines].filter((l) => hit.has(l)).length;
  }
  return out;
}

/** The first file under each package's `src` and `test` modified after `since` (ms), as a path relative to it, or null. */
export function newestChange(packagesDir: string, since: number): string | null {
  const walk = (dir: string): string | null => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === 'dist') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        const hit = walk(p);
        if (hit) return hit;
      } else if (fs.statSync(p).mtimeMs > since) return p;
    }
    return null;
  };
  for (const pkg of fs.existsSync(packagesDir) ? fs.readdirSync(packagesDir) : []) {
    for (const part of ['src', 'test']) {
      const dir = path.join(packagesDir, pkg, part);
      if (!fs.existsSync(dir)) continue;
      const hit = walk(dir);
      if (hit) return path.relative(packagesDir, hit).split(path.sep).join('/');
    }
  }
  return null;
}

export function coverageItem(engineDir: string): Item {
  const file = path.join(engineDir, 'coverage', 'coverage-final.json');
  const owner = 'run `make engine-test` (it writes the numbers and gates each package)';
  if (!fs.existsSync(file))
    return {
      line: 'engine/ coverage at least 95%: not measured in this run',
      status: 'pending',
      owner,
    };
  const lines = coverageLines(
    JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, IstanbulFile>,
    packageFolders(engineDir),
  );
  let total = 0;
  let covered = 0;
  for (const p of Object.values(lines)) {
    total += p.total;
    covered += p.covered;
  }
  const pct = total ? (100 * covered) / total : 0;
  const written = fs.statSync(file).mtime;
  const when = written.toISOString().slice(0, 16).replace('T', ' ');
  // Numbers from before the last change to a source or test file say nothing about this tree: not a pass.
  const newer = packageFolders(engineDir)
    .map((from) => newestChange(from, written.getTime()))
    .find((found) => found !== null);
  if (newer)
    return {
      line: `engine/ line coverage ${pct.toFixed(1)}% was measured ${when} UTC, before ${newer} changed: stale, not counted`,
      status: 'pending',
      owner,
    };
  return {
    line: `engine/ line coverage ${pct.toFixed(1)}% (${covered} of ${total} lines, packages ${Object.keys(lines).length}, measured ${when} UTC) against 95%`,
    status: pct >= 95 ? 'met' : 'pending',
    owner: pct >= 95 ? undefined : 'each package owner raises it; the gate is per package',
  };
}

// -- criterion 1: traces ----------------------------------------------------------------------------------------------

export function traceItems(
  target: string,
  reports: readonly ReplayReport[],
  skipped: readonly string[],
  stale: readonly string[],
  acceptedCount: number,
  /** Traces that fail today because their routes are not built: the task that builds them and the steps that fail. */
  unbuilt: Readonly<Record<string, { task: string; steps: readonly string[] }>> = {},
): Item[] {
  const steps = reports.reduce((n, r) => n + r.steps.length, 0);
  const failed = reports.filter((r) => !r.ok);
  const failingSteps = (r: ReplayReport) => r.steps.filter((x) => !x.ok).map((x) => x.name);
  const waiting = failed.filter((r) => unbuilt[r.scenario] !== undefined);
  const broken = failed.filter((r) => unbuilt[r.scenario] === undefined);
  const problems: string[] = broken.map((r) => `${r.scenario}: ${failingSteps(r).join('; ')}`);
  const replayed = new Set(reports.map((r) => r.scenario));
  // A listed trace must still exist and still fail, and only at the steps listed: a new failure in a trace that is
  // waiting for its routes is a regression, not a wait, and a step that passes now is a line to delete.
  for (const [name, entry] of Object.entries(unbuilt)) {
    if (!replayed.has(name)) {
      problems.push(
        `${name} is listed in owners.json "traces" but is not a trace that was replayed`,
      );
      continue;
    }
    const report = reports.find((r) => r.scenario === name)!;
    const failing = failingSteps(report);
    if (failing.length === 0)
      problems.push(`${name} passes now: delete it from owners.json "traces"`);
    for (const step of failing.filter((x) => !entry.steps.includes(x)))
      problems.push(`${name}: step "${step}" fails and is not listed in owners.json "traces"`);
    for (const step of entry.steps.filter((x) => failing.length > 0 && !failing.includes(x)))
      problems.push(`${name}: step "${step}" passes now: delete it from owners.json "traces"`);
  }
  const items: Item[] = [
    {
      line: `traces replayed against ${target}: ${reports.length - failed.length} of ${reports.length} pass (${plural(steps, 'step')}); ${broken.length} fail, ${waiting.length} wait for routes not built yet`,
      status: reports.length === 0 || problems.length ? 'failed' : 'met',
      detail: problems,
    },
  ];
  for (const r of waiting) {
    const bad = failingSteps(r).length;
    items.push({
      line: `trace ${r.scenario}: ${r.steps.length - bad} of ${r.steps.length} steps pass; ${plural(bad, 'failing step')} pinned in owners.json`,
      status: 'pending',
      owner: unbuilt[r.scenario]!.task,
    });
  }
  if (skipped.length)
    items.push({
      line: `traces the ${target} does not serve: ${skipped.join(', ')}`,
      status: 'pending',
      owner: 'replay against `--target ts` (the real sidecar)',
    });
  items.push({
    line: `accepted differences: ${acceptedCount} in accepted.json, ${stale.length} stale`,
    status: stale.length ? 'failed' : 'met',
    detail: stale.map((id) => `${id} covers no difference any more: delete it`),
  });
  return items;
}

// -- criterion 1: every error code of the contract ------------------------------------------------------------------------

/** The codes recorded responses carry: every `code` string, and the keys of a `skipped` count (a bundle import). */
export function tracedCodes(traces: readonly Trace[]): Set<string> {
  const seen = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (typeof node !== 'object' || node === null) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === 'code' && typeof value === 'string') seen.add(value);
      if (key === 'skipped' && typeof value === 'object' && value !== null)
        for (const code of Object.keys(value)) seen.add(code);
      walk(value);
    }
  };
  for (const trace of traces)
    for (const step of trace.steps)
      if (step.response.body.kind === 'json') walk(step.response.body.value);
  return seen;
}

/** `engine/conformance/codes.json`: the codes no trace can produce, and what checks each instead. */
export interface CodesFile {
  /** A named engine test (relative to `engine/`): a passing test of it names the code in its title. */
  tests: Record<string, { test: string; why: string }>;
  /** Codes the engine cannot produce yet: the task that builds them. */
  pending: Record<string, { task: string; why: string }>;
}

/**
 * Each code of errors.json is produced by a recorded trace, else checked by the engine test codes.json names (it must
 * pass, and a passing test's title must name the code), else pending with its owner. An entry for a code a trace
 * produces, or for no code at all, is stale and fails. `results` is null when the suites were not run.
 */
export function codeItems(
  errorCodes: readonly string[],
  traced: ReadonlySet<string>,
  file: CodesFile,
  results: ReadonlyMap<string, SuiteResult> | null,
  conformance: string,
): Item[] {
  const problems: string[] = [];
  const listed = [...Object.keys(file.tests), ...Object.keys(file.pending)];
  for (const code of listed) {
    if (!errorCodes.includes(code)) problems.push(`${code}: codes.json lists no such code`);
    else if (traced.has(code))
      problems.push(`${code}: a trace produces it now: delete it from codes.json`);
  }
  for (const code of Object.keys(file.tests))
    if (code in file.pending) problems.push(`${code}: listed twice in codes.json`);
  let byTest = 0;
  for (const [code, entry] of Object.entries(file.tests)) {
    if (!entry.why?.trim()) problems.push(`${code}: needs why no trace can produce it`);
    if (!results) continue;
    const r = results.get(`engine/${entry.test}`);
    const named = new RegExp(`\\b${code}\\b`);
    if (!r || r.error || r.failed || r.skipped || r.passed === 0)
      problems.push(`${code}: ${entry.test} did not run and pass`);
    else if (!r.passedTitles.some((t) => named.test(t)))
      problems.push(`${code}: no passing test of ${entry.test} names it in its title`);
    else byTest++;
  }
  const missing = errorCodes.filter((c) => !traced.has(c) && !listed.includes(c)).sort();
  const byTrace = errorCodes.filter((c) => traced.has(c)).length;
  const held = results
    ? `${byTest} by a named engine test (codes.json)`
    : `${Object.keys(file.tests).length} listed in codes.json, whose tests did not run`;
  const items: Item[] = [
    {
      line: `error codes of the contract: ${byTrace} of ${errorCodes.length} produced by a trace, ${held}, ${Object.keys(file.pending).length} pending, ${missing.length} unaccounted for`,
      status: problems.length
        ? 'failed'
        : missing.length || (!results && Object.keys(file.tests).length > 0)
          ? 'pending'
          : 'met',
      owner: missing.length
        ? `${conformance} (record the scenario) or the package that owns the route`
        : 'run without --no-suites',
      detail: [
        ...problems,
        ...(missing.length ? [`no trace and no check: ${missing.join(', ')}`] : []),
      ],
    },
  ];
  const byTask = new Map<string, string[]>();
  for (const [code, entry] of Object.entries(file.pending))
    byTask.set(entry.task, [...(byTask.get(entry.task) ?? []), `${code} (${entry.why})`]);
  for (const [task, codes] of byTask)
    items.push({
      line: `codes the engine does not produce yet: ${plural(codes.length, 'code')}`,
      status: 'pending',
      owner: task,
      detail: codes,
    });
  return items;
}

// -- criterion 3: goldens, step by step -----------------------------------------------------------------------------------

export interface StepsFile {
  suites: Record<string, string[]>;
  order: { data: string; test: string };
  steps: Record<
    string,
    {
      goldens?: ({ data: string; id: string; key?: string } | { test: string })[];
      exempt?: string;
    }
  >;
}

export interface StepCoverage {
  /** Step names of the recorded pipeline that have no entry. */
  missing: string[];
  /** Entries for a step the recorded pipeline does not have. */
  unknown: string[];
  problems: string[];
  covered: number;
  exempt: string[];
  /** Every Vitest file the covered steps rely on. */
  files: string[];
}

function ids(data: unknown, key: string | undefined): Set<string> {
  const node = key ? (data as Record<string, unknown>)[key] : data;
  const list = Array.isArray(node)
    ? node
    : node && typeof node === 'object' && 'cases' in node
      ? (node as { cases: unknown[] }).cases
      : node && typeof node === 'object'
        ? Object.keys(node)
        : [];
  return new Set(list.map((c) => (typeof c === 'string' ? c : String((c as { id: string }).id))));
}

/** True when `source` names the data file by its folder and its file name (how the suites build the path). */
export function mentions(source: string, dataPath: string): boolean {
  const parts = dataPath.split('/');
  const file = parts.at(-1)!;
  const folder = parts.at(-2)!;
  return source.includes(file) && source.includes(folder);
}

/** Checks `steps.json` against the recorded step list and against the data and test files it names. */
export function checkSteps(
  file: StepsFile,
  oracleSteps: readonly string[],
  repo: string,
): StepCoverage {
  const problems: string[] = [];
  const files = new Set<string>([file.order.test]);
  const exempt: string[] = [];
  let covered = 0;
  const cache = new Map<string, unknown>();
  const load = (rel: string) => {
    if (!cache.has(rel)) cache.set(rel, JSON.parse(fs.readFileSync(path.join(repo, rel), 'utf8')));
    return cache.get(rel);
  };
  const exists = (rel: string) => fs.existsSync(path.join(repo, rel));
  if (!exists(file.order.test)) problems.push(`order test ${file.order.test} does not exist`);
  for (const [name, entry] of Object.entries(file.steps)) {
    if (entry.exempt !== undefined) {
      if (!entry.exempt.trim()) problems.push(`${name}: an exemption needs a reason`);
      else exempt.push(name);
      continue;
    }
    if (!entry.goldens?.length) {
      problems.push(`${name}: no golden listed`);
      continue;
    }
    let ok = true;
    for (const g of entry.goldens) {
      if ('test' in g) {
        if (!exists(g.test)) {
          ok = false;
          problems.push(`${name}: test ${g.test} does not exist`);
        } else files.add(g.test);
        continue;
      }
      if (!exists(g.data)) {
        ok = false;
        problems.push(`${name}: data ${g.data} does not exist`);
        continue;
      }
      if (!ids(load(g.data), g.key).has(g.id)) {
        ok = false;
        problems.push(`${name}: ${g.id} is not in ${g.data}`);
      }
      const suites = file.suites[g.data];
      if (!suites?.length) {
        ok = false;
        problems.push(`${name}: no suite runs ${g.data}`);
      } else if (
        !suites.some(
          (x) => exists(x) && mentions(fs.readFileSync(path.join(repo, x), 'utf8'), g.data),
        )
      ) {
        // An emptied loop, or a suite that stopped reading the data, would still "pass": the source must name it.
        ok = false;
        problems.push(
          `${name}: no suite of ${g.data} reads it (none mentions its folder and file name)`,
        );
      }
      for (const s of suites ?? []) {
        if (!exists(s)) {
          ok = false;
          problems.push(`${name}: suite ${s} does not exist`);
        } else files.add(s);
      }
    }
    if (ok) covered++;
  }
  const names = new Set(Object.keys(file.steps));
  return {
    missing: oracleSteps.filter((s) => !names.has(s)),
    unknown: [...names].filter((s) => !oracleSteps.includes(s)),
    problems,
    covered,
    exempt,
    files: [...files].sort(),
  };
}

export function stepItems(c: StepCoverage, total: number): Item[] {
  const bad = c.missing.length + c.unknown.length + c.problems.length;
  return [
    {
      line: `pipeline steps with a golden: ${c.covered} of ${total} (${plural(c.exempt.length, 'exemption')}: ${c.exempt.join(', ') || 'none'})`,
      status: bad ? 'failed' : 'met',
      detail: [
        ...c.missing.map((s) => `${s}: the pipeline builds this step and no golden covers it`),
        ...c.unknown.map((s) => `${s}: listed, but the pipeline builds no such step`),
        ...c.problems,
      ],
    },
  ];
}

// -- running the suites -------------------------------------------------------------------------------------------------

export interface SuiteResult {
  file: string;
  passed: number;
  failed: number;
  skipped: number;
  failures: string[];
  /** Full names of the tests that passed. */
  passedTitles: string[];
  /** Why it could not run (a model that is missing, no output). */
  error?: string;
}

interface VitestJson {
  testResults: {
    name: string;
    assertionResults: { title: string; fullName?: string; status: string }[];
  }[];
}

/** The path with links resolved (macOS reports /private/var for /var), as written when it is not there. */
const real = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

/** Runs the Vitest files one process at a time (`--maxWorkers=1`) and reads the JSON report. */
export function runSuites(
  files: readonly string[],
  repo: string,
  options: { vitest?: string; timeoutMs?: number } = {},
): SuiteResult[] {
  const engine = path.join(repo, 'engine');
  const vitest = options.vitest ?? path.join(engine, 'node_modules', 'vitest', 'vitest.mjs');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'imageprep-report-'));
  try {
    const results: SuiteResult[] = [];
    const rel = files.map((f) =>
      path.relative(engine, path.join(repo, f)).split(path.sep).join('/'),
    );
    const report = path.join(out, 'vitest.json');
    const run = spawnSync(
      process.execPath,
      [vitest, 'run', ...rel, '--maxWorkers=1', '--reporter=json', `--outputFile=${report}`],
      {
        cwd: engine,
        encoding: 'utf8',
        timeout: options.timeoutMs ?? 900_000,
        killSignal: 'SIGKILL',
      },
    );
    const parsed = fs.existsSync(report)
      ? (JSON.parse(fs.readFileSync(report, 'utf8')) as VitestJson)
      : null;
    for (const [i, file] of files.entries()) {
      const hit = parsed?.testResults.find((r) => real(r.name) === real(path.resolve(repo, file)));
      if (!hit) {
        results.push({
          file,
          passed: 0,
          failed: 0,
          skipped: 0,
          failures: [],
          passedTitles: [],
          error: `no result (exit ${run.status}${run.error ? `, ${run.error.message}` : ''}) for ${rel[i]}`,
        });
        continue;
      }
      const r = hit.assertionResults;
      results.push({
        file,
        passed: r.filter((a) => a.status === 'passed').length,
        failed: r.filter((a) => a.status === 'failed').length,
        skipped: r.filter((a) => !['passed', 'failed'].includes(a.status)).length,
        failures: r.filter((a) => a.status === 'failed').map((a) => a.fullName ?? a.title),
        passedTitles: r.filter((a) => a.status === 'passed').map((a) => a.fullName ?? a.title),
      });
    }
    return results;
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
}

/** A suite passes only when it ran at least one test, none failed and none was skipped. */
export function suiteItems(results: readonly SuiteResult[]): Item[] {
  const ran = results.reduce((n, r) => n + r.passed + r.failed, 0);
  const bad = results.filter((r) => r.error || r.failed || r.skipped || r.passed + r.failed === 0);
  return [
    {
      line: `golden suites run: ${results.length - bad.length} of ${results.length} files pass, ${plural(ran, 'test')} run`,
      status: bad.length ? 'failed' : 'met',
      detail: bad.map(
        (r) =>
          `${r.file}: ${r.error ?? (r.passed + r.failed === 0 ? 'ran no test' : `${r.failed} failed, ${r.skipped} skipped`)}${r.failures.length ? ` (${r.failures.slice(0, 3).join('; ')})` : ''}`,
      ),
    },
  ];
}

// -- the text ---------------------------------------------------------------------------------------------------------------

const MARK: Record<Status, string> = { met: 'ok     ', pending: 'PENDING', failed: 'FAILED ' };

export function formatFullReport(report: Report): string {
  const out: string[] = [`Conformance report (${report.target})`, ''];
  for (const c of report.criteria) {
    out.push(`Criterion ${c.id}: ${c.title}: ${statusOf(c.items).toUpperCase()}`);
    for (const item of c.items) {
      out.push(`  ${MARK[item.status]} ${item.line}`);
      if (item.status === 'pending' && item.owner) out.push(`          owner: ${item.owner}`);
      for (const d of (item.detail ?? []).filter(Boolean)) out.push(`          ${d}`);
    }
    out.push('');
  }
  const all = report.criteria.map((c) => statusOf(c.items));
  out.push(
    `Summary: ${all.filter((s) => s === 'met').length} met, ${all.filter((s) => s === 'pending').length} pending, ${all.filter((s) => s === 'failed').length} failed of ${all.length} criteria`,
  );
  return out.join('\n');
}

/** Exit code: 1 on any failure; with `strict` (the full evidence) also on anything pending. */
export function reportExit(report: Report, strict: boolean): number {
  const all = report.criteria.map((c) => statusOf(c.items));
  return all.includes('failed') || (strict && all.includes('pending')) ? 1 : 0;
}

// -- the accepted differences, each by what really holds it --------------------------------------------------------------

export interface AcceptedLike {
  id: string;
  trace?: string;
  test?: string;
  golden?: string[];
  cvGolden?: string[];
  packageOnly?: boolean;
}

/** Cases of a golden data file that name an accepted entry (`accepted` on the case). */
export type CaseNames = Readonly<Record<string, string | undefined>>;

/**
 * What holds each accepted difference, said exactly. A **trace** entry is held by a replayed step it covers (staleness
 * is checked: `staleIds`), or, `packageOnly`, by the packages' own replay tests passing. A **golden** or **cv** entry is
 * held when its cases and the entry name each other (a case that is not loosened any more makes the entry stale) and
 * the golden suite passed. A **test** entry is held by its file passing; whether it is still needed cannot be read from
 * a test, so that is not claimed, and the entries whose id is also in a passing test's title are counted apart.
 */
export function acceptedItems(
  accepted: readonly AcceptedLike[],
  input: {
    staleIds: readonly string[];
    results: ReadonlyMap<string, SuiteResult>;
    pixelCases: CaseNames;
    cvCases: CaseNames;
    pixelSuite: string;
    cvSuite: string;
    packageReplays: readonly string[];
  },
): Item[] {
  const problems: string[] = [];
  const passes = (f: string) => {
    const r = input.results.get(f);
    return !!r && !r.error && !r.failed && !r.skipped && r.passed > 0;
  };
  let traces = 0;
  let packageOnly = 0;
  let goldens = 0;
  let tests = 0;
  let titled = 0;
  const untitled: string[] = [];
  for (const a of accepted) {
    // An entry may name golden cases and a test (the cv entries do): each is checked.
    if (a.golden || a.cvGolden) {
      goldens++;
      const cases = a.golden ? input.pixelCases : input.cvCases;
      const suite = a.golden ? input.pixelSuite : input.cvSuite;
      for (const id of a.golden ?? a.cvGolden ?? [])
        if (cases[id] !== a.id)
          problems.push(
            `${a.id}: case ${id} is not loosened by this entry (the case names ${cases[id] ?? 'none'})`,
          );
      if (!passes(suite)) problems.push(`${a.id}: the golden suite ${suite} did not pass`);
    }
    if (a.test) {
      tests++;
      const file = `engine/${a.test}`;
      if (!passes(file)) problems.push(`${a.id}: test ${a.test} did not pass`);
      else if (input.results.get(file)!.passedTitles.some((t) => t.includes(a.id))) titled++;
      else untitled.push(a.id);
    }
    if (a.golden || a.cvGolden || a.test) continue;
    if (a.packageOnly) {
      packageOnly++;
    } else {
      traces++;
      if (input.staleIds.includes(a.id)) problems.push(`${a.id}: covers no difference any more`);
    }
  }
  if (packageOnly > 0)
    for (const f of input.packageReplays)
      if (!passes(f)) problems.push(`package-only entries are held by ${f}, which did not pass`);
  return [
    {
      line: `accepted differences: ${accepted.length} entries. Trace ${traces} (each covers a difference in the replay, none stale) and ${packageOnly} package-only (held by the packages' own replays passing); golden and cv ${goldens} (cases and entries name each other, suite passes); test ${tests} (a cv entry may be in both) (the named file passes, ${titled} also name the entry in a passing test's title, ${untitled.length} only in the file: whether a test entry is still needed cannot be read from a test)`,
      status: problems.length ? 'failed' : 'met',
      detail: problems,
    },
  ];
}
