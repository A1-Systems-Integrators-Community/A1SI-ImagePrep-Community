// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The conformance data on disk: `engine/conformance/{scenarios,traces,goldens,accepted.json}`, plus what a module
// keeps in its own `conformance/` folder (scenarios, traces, fixtures, accepted.json).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { GoldenSpec } from './golden.js';
import { limitsFor } from './golden.js';
import { decodeImage, sniffFormat } from './image.js';
import type { AcceptedDifference, GoldenSource, ScenarioSpec, Trace } from './trace.js';

/** Total size of the stored goldens and traces the repository accepts (25 MB). */
export const SIZE_BUDGET_BYTES = 25 * 1024 * 1024;

export interface ManifestEntry extends GoldenSpec {
  scenario: string;
  file: string;
  /** A lossless PNG of the golden, for a format the kit cannot decode. */
  ref?: string;
  bytes: number;
  sha256: string;
}

export interface Manifest {
  version: 1;
  goldens: ManifestEntry[];
}

export interface AcceptedFile {
  accepted: AcceptedDifference[];
}

/** `engine/conformance`, found from this file. */
export function defaultRoot(): string {
  return path.resolve(import.meta.dirname, '..', '..', '..', 'conformance');
}

const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8')) as T;
const writeJson = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};

export function loadManifest(root: string): Manifest {
  const file = path.join(root, 'goldens', 'manifest.json');
  return fs.existsSync(file) ? readJson<Manifest>(file) : { version: 1, goldens: [] };
}

const foldersIn = (dir: string): string[] =>
  fs.existsSync(dir)
    ? fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort()
    : [];

const NOT_MODULES = new Set(['packages', 'conformance', 'node_modules', 'dist', 'coverage']);

/** The folders of an engine that hold packages: its own `packages/`, and those the modules are in. */
export const packageFolders = (engine: string): string[] => [
  path.join(engine, 'packages'),
  ...foldersIn(engine)
    .filter((from) => !NOT_MODULES.has(from))
    .map((from) => path.join(engine, from)),
];

/** `root`, then the `conformance/` folder of each module (`<root>/../<folder>/<module>/conformance`). */
export function dataRoots(root: string): string[] {
  const modules = packageFolders(path.resolve(root, '..'))
    .slice(1)
    .flatMap((from) => foldersIn(from).map((m) => path.join(from, m)))
    .map((module) => path.join(module, 'conformance'))
    .filter((dir) => fs.existsSync(dir));
  return [root, ...modules];
}

/** The data folder that holds `relative`; `root` when none does. */
export function holderOf(root: string, relative: string): string {
  return dataRoots(root).find((dir) => fs.existsSync(path.join(dir, relative))) ?? root;
}

/** `accepted.json`, then each module's own. */
export function loadAccepted(root: string): AcceptedFile {
  return {
    accepted: dataRoots(root)
      .map((dir) => path.join(dir, 'accepted.json'))
      .filter((file) => fs.existsSync(file))
      .flatMap((file) => readJson<AcceptedFile>(file).accepted),
  };
}

function names(dir: string): string[] {
  return fs.existsSync(dir)
    ? fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.slice(0, -5))
        .sort()
    : [];
}

const namesIn = (root: string, folder: string) =>
  [...new Set(dataRoots(root).flatMap((dir) => names(path.join(dir, folder))))].sort();

const jsonIn = <T>(root: string, file: string): T =>
  readJson<T>(path.join(holderOf(root, file), file));

export const listScenarios = (root: string) => namesIn(root, 'scenarios');
export const listTraces = (root: string) => namesIn(root, 'traces');
export const loadScenario = (root: string, name: string) =>
  jsonIn<ScenarioSpec>(root, path.join('scenarios', `${name}.json`));
export const loadTrace = (root: string, name: string) =>
  jsonIn<Trace>(root, path.join('traces', `${name}.json`));

export function goldenSource(root: string): GoldenSource {
  const manifest = loadManifest(root);
  return {
    load(id) {
      const entry = manifest.goldens.find((g) => g.id === id);
      if (!entry) throw new Error(`golden ${id} is not in goldens/manifest.json`);
      const { scenario: _s, file, ref, bytes: _b, sha256: _h, ...spec } = entry;
      void [_s, _b, _h];
      return {
        spec,
        bytes: fs.readFileSync(path.join(root, 'goldens', file)),
        ref: ref ? fs.readFileSync(path.join(root, 'goldens', ref)) : undefined,
      };
    },
  };
}

function extension(spec: GoldenSpec, bytes: Uint8Array): string {
  if (spec.json) return 'json';
  const format = sniffFormat(bytes);
  return format === 'jpeg' ? 'jpg' : format === 'unknown' ? 'bin' : format;
}

/** Write a trace, its golden bodies and the manifest entries of that scenario (replacing the earlier ones). */
export function writeRecording(
  root: string,
  trace: Trace,
  goldens: { spec: GoldenSpec; bytes: Uint8Array; ref?: Uint8Array }[],
): ManifestEntry[] {
  const manifest = loadManifest(root);
  manifest.goldens = manifest.goldens.filter((g) => g.scenario !== trace.name);
  const dir = path.join(root, 'goldens', trace.name);
  fs.rmSync(dir, { recursive: true, force: true });
  const added: ManifestEntry[] = [];
  for (const g of goldens) {
    if (g.spec.class !== 'R' && !g.spec.json && !g.ref) decodeImage(g.bytes); // refuses what the replay could not compare
    const file = `${trace.name}/${g.spec.id}.${extension(g.spec, g.bytes)}`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(root, 'goldens', file), g.bytes);
    const entry: ManifestEntry = {
      ...g.spec,
      scenario: trace.name,
      file,
      bytes: g.bytes.length,
      sha256: createHash('sha256').update(g.bytes).digest('hex'),
    };
    if (g.ref) {
      entry.ref = `${trace.name}/${g.spec.id}.ref.png`;
      fs.writeFileSync(path.join(root, 'goldens', entry.ref), g.ref);
    }
    added.push(entry);
  }
  manifest.goldens.push(...added);
  manifest.goldens.sort((a, b) => a.id.localeCompare(b.id));
  writeJson(path.join(root, 'goldens', 'manifest.json'), manifest);
  // a module's trace is rewritten where the module keeps it
  const relative = path.join('traces', `${trace.name}.json`);
  writeJson(path.join(holderOf(root, relative), relative), trace);
  return added;
}

function folderBytes(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir, { withFileTypes: true }).reduce((sum, e) => {
    const p = path.join(dir, e.name);
    return sum + (e.isDirectory() ? folderBytes(p) : fs.statSync(p).size);
  }, 0);
}

export function dataSize(root: string): { traces: number; goldens: number; total: number } {
  const traces = dataRoots(root).reduce((n, dir) => n + folderBytes(path.join(dir, 'traces')), 0);
  const goldens = folderBytes(path.join(root, 'goldens'));
  return { traces, goldens, total: traces + goldens };
}

/** Problems with the stored data: a golden missing or changed, a tolerance edit without `accepted.json`, a trace for
 * a golden not in the manifest, a size over the budget. `[]` when sound. */
/** Problems with accepted.json: each entry needs a reason, an owner (the package it belongs to), a decision and what it covers: a real step of a
 * real trace, real pixel cases, or a real engine test. */
function pixelCaseIds(root: string): Set<string> {
  const file = path.join(root, 'pixels', 'cases.json');
  if (!fs.existsSync(file)) return new Set();
  return new Set(readJson<{ cases: { id: string }[] }>(file).cases.map((c) => c.id));
}

function cvCaseIds(root: string): Set<string> {
  const file = path.join(root, 'cv', 'cases.json');
  if (!fs.existsSync(file)) return new Set();
  return new Set(readJson<{ cases: { id: string }[] }>(file).cases.map((c) => c.id));
}

/** Source text with `//` and block comments blanked (roughly: a `//` inside a string ends its line early, which
 *  only ever hides a name, never invents one). An entry's id must be in code or a test title, not only a comment. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

export function checkAccepted(file: AcceptedFile, root: string): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const traces = new Set(listTraces(root));
  for (const a of file.accepted) {
    const who = `accepted ${a.id ?? '(no id)'}`;
    if (!a.id || seen.has(a.id)) problems.push(`${who}: id is missing or repeated`);
    seen.add(a.id);
    if (!a.reason?.trim()) problems.push(`${who}: needs a reason`);
    if (!a.owner?.trim()) problems.push(`${who}: needs an owner`);
    if (!/^(first version$|#\d+|[A-Z]+-\d+)/.test(a.decision ?? '')) {
      problems.push(
        `${who}: needs a decision: the issue or pull request that accepted it (#<n>), or "first version"`,
      );
    }
    if (a.cvGolden) {
      // A cv entry: every named case exists in conformance/cv/cases.json; a `test` may follow
      const cases = cvCaseIds(root);
      for (const id of a.cvGolden)
        if (!cases.has(id)) problems.push(`${who}: cv case ${id} does not exist`);
      if (a.cvGolden.length === 0) problems.push(`${who}: names no cv case`);
      if (!a.test && !a.golden) continue;
    }
    if (a.golden) {
      // A pixel entry: every named case exists in conformance/pixels/cases.json
      const cases = pixelCaseIds(root);
      for (const id of a.golden)
        if (!cases.has(id)) problems.push(`${who}: pixel case ${id} does not exist`);
      if (a.golden.length === 0) problems.push(`${who}: names no pixel case`);
      continue;
    }
    if (a.test) {
      // A behaviour entry: the engine test that pins it exists (the root is engine/conformance) and names the entry
      const test = path.join(root, '..', a.test);
      if (!fs.existsSync(test) || !fs.statSync(test).isFile())
        problems.push(`${who}: test ${a.test} does not exist`);
      else if (!withoutComments(fs.readFileSync(test, 'utf8')).includes(a.id))
        problems.push(`${who}: test ${a.test} does not name ${a.id} outside a comment`);
      const positive = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x > 0;
      if (a.file !== undefined || a.maxDiff !== undefined || a.maxTestDiff !== undefined) {
        // a numeric entry: the case it loosens and by how much, overall and per named test
        if (typeof a.file !== 'string' || !a.file) problems.push(`${who}: needs a file`);
        if (!positive(a.maxDiff)) problems.push(`${who}: needs a positive maxDiff`);
        if (
          a.maxTestDiff !== undefined &&
          (typeof a.maxTestDiff !== 'object' ||
            a.maxTestDiff === null ||
            !Object.values(a.maxTestDiff).every(positive))
        )
          problems.push(`${who}: maxTestDiff needs a positive bound per test`);
      }
      continue;
    }
    if (!Array.isArray(a.paths) || a.paths.length === 0) problems.push(`${who}: needs paths`);
    if (!a.trace || !traces.has(a.trace)) problems.push(`${who}: trace ${a.trace} does not exist`);
    else if (!loadTrace(root, a.trace).steps.some((s) => s.name === a.step)) {
      problems.push(`${who}: trace ${a.trace} has no step "${a.step}"`);
    }
  }
  return problems;
}

export function checkData(root: string, budget = SIZE_BUDGET_BYTES): string[] {
  const problems: string[] = checkAccepted(loadAccepted(root), root);
  const manifest = loadManifest(root);
  const accepted = new Set(loadAccepted(root).accepted.map((a) => a.id));
  for (const g of manifest.goldens) {
    const file = path.join(root, 'goldens', g.file);
    if (!fs.existsSync(file)) {
      problems.push(`golden ${g.id}: ${g.file} is missing`);
      continue;
    }
    const bytes = fs.readFileSync(file);
    if (createHash('sha256').update(bytes).digest('hex') !== g.sha256)
      problems.push(`golden ${g.id}: ${g.file} differs from the manifest's sha256`);
    try {
      limitsFor(g);
    } catch (error) {
      problems.push((error as Error).message);
    }
    if (g.accepted && !accepted.has(g.accepted))
      problems.push(`golden ${g.id}: accepted "${g.accepted}" is not in accepted.json`);
    if (g.ref && !fs.existsSync(path.join(root, 'goldens', g.ref)))
      problems.push(`golden ${g.id}: ${g.ref} is missing`);
  }
  const ids = new Set(manifest.goldens.map((g) => g.id));
  for (const name of listTraces(root)) {
    for (const step of loadTrace(root, name).steps) {
      if (step.response.body.kind === 'golden' && !ids.has(step.response.body.id)) {
        problems.push(
          `trace ${name}: step "${step.name}" names golden ${step.response.body.id}, which is not in the manifest`,
        );
      }
    }
  }
  const size = dataSize(root);
  if (size.total > budget)
    problems.push(`traces and goldens take ${size.total} bytes, over the ${budget} budget`);
  return problems;
}
