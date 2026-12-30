// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `node engine/tools/conformance.mjs <command>` (make engine-conformance):
//   check                           the stored traces and goldens are sound (hashes, budget, accepted.json)
//   replay [--target T] [--trace N] every trace against an engine; T is stub (default), ts or child:<sidecar-dev.mjs>
//   report [--target T] [--strict] [--json] [--no-suites]   criteria 1 to 4 in one report (make engine-conformance)
//   fuzz [--seed N] [--runs N] [--show N]   the contract fuzz alone, against the built sidecar
//   record --base-url U --token-file F [--scenario N]   record scenarios from a running server
//   serve --port P --token-file F    the stub engine on a fixed port, until SIGTERM (the Playwright engine check)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  connectServer,
  bootChild,
  bootServer,
  type BootedServer,
  type Start,
  developmentMainToken,
} from './server.js';
import { buildContract, forBuild, loadCodes, partHarnesses } from './parts.js';
import { emptyTally, operationsOf } from './fuzz.js';
import { FUZZ_RUNS, FUZZ_SEED, fuzzPass, operationName } from './fuzz-run.js';
import { playwrightItems } from './playwright.js';
import {
  checkSteps,
  coverageItem,
  acceptedItems,
  formatFullReport,
  reportExit,
  runSuites,
  type SuiteResult,
  stepItems,
  suiteItems,
  traceItems,
  codeItems,
  tracedCodes,
  type Criterion,
  type Item,
  type Owners,
  type StepsFile,
} from './report.js';
import {
  checkData,
  dataRoots,
  dataSize,
  defaultRoot,
  goldenSource,
  listScenarios,
  listTraces,
  loadAccepted,
  loadManifest,
  loadScenario,
  loadTrace,
  writeRecording,
} from './store.js';
import {
  formatReport,
  recordScenario,
  replayTrace,
  staleAccepted,
  type AcceptedDifference,
  type ReplayReport,
} from './trace.js';

export interface Io {
  out(line: string): void;
  err(line: string): void;
}

const consoleIo: Io = { out: (l) => console.log(l), err: (l) => console.error(l) };

function flags(argv: string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--'))
      map.set(a.slice(2), argv[i + 1] && !argv[i + 1]!.startsWith('--') ? argv[++i]! : 'true');
  }
  return map;
}

export function checkCommand(root: string, io: Io): number {
  const problems = checkData(root);
  const size = dataSize(root);
  io.out(`traces ${size.traces} bytes, goldens ${size.goldens} bytes`);
  for (const p of problems) io.err(`DATA: ${p}`);
  return problems.length ? 1 : 0;
}

/** What only an attached engine needs: its main token (main-only routes) and its data folder. */
export interface Oracle {
  mainTokenFile?: string;
  dataDir?: string;
}

const readToken = (file?: string): string => (file ? fs.readFileSync(file, 'utf8').trim() : '');

async function bootTarget(
  root: string,
  target: string,
  start: Start,
  tokenFile?: string,
  oracle: Oracle = {},
): Promise<BootedServer> {
  if (target === 'stub') return bootServer({ start });
  if (target === 'ts') {
    // The bundles of make engine-build: the development engine through its launcher, or the shipped one as the shell starts it.
    const name = start === 'development' ? 'sidecar-dev.mjs' : 'sidecar.mjs';
    const bundle = path.resolve(root, '..', 'dist', name);
    if (!fs.existsSync(bundle)) throw new Error(`no ${bundle}: run make engine-build`);
    const env =
      start === 'development' ? (await partHarnesses(root)).map((part) => part.env?.() ?? {}) : [];
    return bootChild({
      command: process.execPath,
      args: [bundle, '--data-dir', '{dataDir}'],
      devTest: start === 'development',
      start,
      env: Object.assign({}, ...env) as Record<string, string>,
    });
  }
  if (target.startsWith('attach:')) {
    // A server that already runs: its launch token comes from a file, never the command line.
    if (!tokenFile) throw new Error('--target attach:<url> needs --token-file');
    const baseUrl = target.slice(7);
    const launchToken = fs.readFileSync(tokenFile, 'utf8').trim();
    const mainToken = readToken(oracle.mainTokenFile) || developmentMainToken(launchToken);
    const client = () => connectServer(baseUrl, launchToken, mainToken);
    return {
      baseUrl,
      port: Number(new URL(baseUrl).port),
      dataDir: oracle.dataDir ?? '',
      launchToken,
      mainToken,
      start,
      client,
      close: async () => undefined,
    };
  }
  if (target.startsWith('child:')) {
    return bootChild({
      command: process.execPath,
      args: [target.slice(6), '--data-dir', '{dataDir}'],
      devTest: start === 'development',
      start,
    });
  }
  throw new Error(`unknown target ${target}: use stub, ts or child:<path to sidecar-dev.mjs>`);
}

/**
 * The accepted differences a replay against `target` may use. The built sidecar gets every entry except `packageOnly`
 * ones (a difference only the packages' own replays have, because they run without the sidecar's exif probe): were they
 * allowed here, a sidecar with the probe unwired would pass criterion 1. A package's replay test opts in by loading all
 * entries itself. The stub and an attached engine (`attach:`) replay with none.
 */
export function acceptedFor(
  target: string,
  all: readonly AcceptedDifference[],
): AcceptedDifference[] {
  const isEngine = target === 'ts' || target.startsWith('child:');
  return isEngine ? all.filter((a) => !a.packageOnly) : [];
}

export interface Replayed {
  reports: ReplayReport[];
  skipped: string[];
  stale: string[];
  accepted: AcceptedDifference[];
}

export interface ReplayOptions extends Oracle {
  target: string;
  trace?: string;
  outDir: string;
  tokenFile?: string;
}

/** Replays the traces against `options.target` and returns the reports (printing each through `io`). */
export async function replayReports(
  root: string,
  options: ReplayOptions,
  io: Io,
): Promise<Replayed> {
  const all = options.trace ? [options.trace] : listTraces(root);
  const names = options.target === 'stub' ? all.filter((n) => loadTrace(root, n).stub) : all;
  const skipped = all.filter((n) => !names.includes(n));
  const goldens = goldenSource(root);
  // Accepted differences are the engine's: the stub and an attached engine (attach:) replay with none.
  const accepted = acceptedFor(options.target, loadAccepted(root).accepted);
  const reports: ReplayReport[] = [];
  for (const name of names) {
    const recorded = loadTrace(root, name);
    const server = await bootTarget(
      root,
      options.target,
      recorded.start ?? 'development',
      options.tokenFile,
      options,
    );
    try {
      // the stub answers as recorded; any other target is this tree's build
      const trace = options.target === 'stub' ? recorded : await forBuild(recorded, root);
      const report = await replayTrace(
        trace,
        {
          client: server.client(),
          root,
          origins: [server.baseUrl, `http://localhost:${server.port}`],
          dataDir: server.dataDir,
        },
        goldens,
        accepted,
      );
      reports.push(report);
      io.out(formatReport(report));
      for (const step of report.steps) {
        if (step.golden?.diffImage) {
          fs.mkdirSync(options.outDir, { recursive: true });
          const file = path.join(options.outDir, `${step.golden.id}-diff.png`);
          fs.writeFileSync(file, step.golden.diffImage);
          io.out(`       difference image: ${file}`);
        }
      }
    } finally {
      await server.close();
    }
  }
  return { reports, skipped, stale: staleAccepted(reports, accepted), accepted };
}

export async function replayCommand(root: string, options: ReplayOptions, io: Io): Promise<number> {
  const { reports, skipped, stale } = await replayReports(root, options, io);
  if (skipped.length) io.out(`skipped (the stub does not serve them): ${skipped.join(', ')}`);
  const steps = reports.reduce((n, r) => n + r.steps.length, 0);
  const failed = reports.filter((r) => !r.ok).length;
  io.out(
    `conformance (${options.target}): ${reports.length} traces, ${steps} steps, ${failed} traces failed`,
  );
  for (const id of stale)
    io.err(`accepted ${id} covers no difference any more: delete it from accepted.json`);
  if (reports.length === 0) {
    io.err('no trace ran: none is stored under conformance/traces');
    return 1;
  }
  return failed || stale.length ? 1 : 0;
}

/**
 * Serve the stub engine on a fixed port with the launch token from a file, until `stop` fires: the Playwright engine
 * check's stand-in backend (`e2e/engine/stack.mjs`, ENGINE=stub). Prints `READY {"port":N}` like a sidecar.
 */
export async function serveCommand(
  options: { port: number; tokenFile: string; start: Start },
  io: Io,
  stop: AbortSignal,
): Promise<number> {
  const server = await bootServer({
    start: options.start,
    port: options.port,
    launchToken: fs.readFileSync(options.tokenFile, 'utf8').trim(),
  });
  io.out(`READY ${JSON.stringify({ port: server.port })}`);
  await new Promise<void>((resolve) => {
    if (stop.aborted) resolve();
    stop.addEventListener('abort', () => resolve(), { once: true });
  });
  await server.close();
  return 0;
}

const readJson = <T>(file: string): T => JSON.parse(fs.readFileSync(file, 'utf8')) as T;

const suiteFailed = (r: SuiteResult) => !!r.error || r.failed > 0 || r.skipped > 0;

/** The contract fuzz (criterion 1): every operation of the frozen OpenAPI, started as development does and as the shell does. */
export async function fuzzItem(
  root: string,
  target: string,
  options: { seed: number; runs?: number; show?: number },
): Promise<Item> {
  if (target !== 'ts' && !target.startsWith('child:'))
    return {
      line: `contract fuzz: not run against ${target}`,
      status: 'pending',
      owner: 'run against `--target ts` (the real sidecar)',
    };
  const parts = (await partHarnesses(root)).flatMap((p) => (p.fuzz ? [p.fuzz] : []));
  const operations = operationsOf(
    buildContract(root).openapi,
    Object.assign({}, ...parts.map((p) => p.bodies)),
  );
  const tally = emptyTally();
  for (const start of ['development', 'desktop'] as const) {
    const server = await bootTarget(root, target, start);
    try {
      await fuzzPass(
        {
          server,
          start,
          operations,
          parts,
          seed: options.seed,
          runs: options.runs ?? FUZZ_RUNS[start],
        },
        path.join(root, 'fixtures'),
        tally,
      );
    } finally {
      await server.close();
    }
  }
  const unreached = operations.map(operationName).filter((n) => !tally.reached.has(n));
  const statuses = Object.entries(tally.statuses)
    .map(([s, n]) => `${s}: ${n}`)
    .join(', ');
  const failed = tally.violations.length > 0 || unreached.length > 0 || tally.requests === 0;
  return {
    line: `contract fuzz (seed ${options.seed}): ${tally.requests} requests over ${Object.keys(tally.sent).length} of ${operations.length} operations, ${operations.length - unreached.length} reached past the gate and the session; ${tally.violations.length} answers break the contract (statuses ${statuses})`,
    status: failed ? 'failed' : 'met',
    detail: [
      ...tally.violations
        .slice(0, options.show ?? 12)
        .map((v) => `${v.operation}: ${v.why}\n            ${v.request}`),
      ...unreached.slice(0, 8).map((n) => `never past the gate or the session: ${n}`),
      ...(unreached.length > 8 ? [`and ${unreached.length - 8} more operations`] : []),
    ],
  };
}

export interface ReportOptions {
  target: string;
  strict: boolean;
  json: boolean;
  /** Run the golden and accepted-difference Vitest files (default); false lists only what is static. */
  suites: boolean;
  outDir: string;
}

/**
 * `make engine-conformance`: conformance criteria 1 to 4 (docs/reference/testing.md, "Conformance classes"), one
 * report. It replays the traces, runs the golden and accepted-difference suites with Vitest (one worker), checks the
 * coverage, the step list against the recorded pipeline's and the Playwright runner, and says per criterion what
 * passes, what is pending and which task owns it.
 */
export async function reportCommand(root: string, options: ReportOptions, io: Io): Promise<number> {
  const engine = path.resolve(root, '..');
  const repo = path.resolve(engine, '..');
  const owners = readJson<Owners>(path.join(root, 'owners.json'));
  // the engine's own steps, then each module's
  const stepLists = dataRoots(root)
    .map((dir) => path.join(dir, 'steps.json'))
    .filter((file) => fs.existsSync(file))
    .map((file) => readJson<StepsFile>(file));
  const orders = stepLists.map(
    (s) => readJson<{ steps: string[] }>(path.join(repo, s.order.data)).steps,
  );
  const quiet: Io = { out: () => undefined, err: () => undefined };

  // Criterion 1: the traces, the error codes and the fuzz
  const c1: Item[] = [];
  const replayed = await replayReports(
    root,
    { target: options.target, outDir: options.outDir },
    quiet,
  );
  c1.push(
    ...traceItems(
      options.target,
      replayed.reports,
      replayed.skipped,
      replayed.stale,
      loadAccepted(root).accepted.length,
      options.target === 'ts' ? owners.traces : undefined,
    ),
  );
  const dataProblems = checkData(root);
  const size = dataSize(root);
  c1.push({
    line: `stored traces and goldens are sound (${size.traces + size.goldens} bytes of 25 MiB; hashes, accepted.json entries): ${dataProblems.length} problems`,
    status: dataProblems.length ? 'failed' : 'met',
    detail: dataProblems,
  });
  // Criterion 2: the coverage
  const c2: Item[] = [coverageItem(engine)];

  // Criterion 3: goldens, step by step, and the accepted differences' tests
  const coverage = stepLists.map((s, i) => checkSteps(s, orders[i]!, repo));
  const codes = loadCodes(root);
  const codeTests = [...new Set(Object.values(codes.tests).map((e) => `engine/${e.test}`))];
  let ran: Map<string, SuiteResult> | null = null;
  const c3: Item[] = coverage.flatMap((c, i) => stepItems(c, orders[i]!.length));
  const stepFiles = coverage.flatMap((c) => c.files);
  const accepted = loadAccepted(root).accepted;
  const acceptedTests = [
    ...new Set(accepted.flatMap((a) => (a.test ? [`engine/${a.test}`] : []))),
  ].sort();
  const traceGoldens = replayed.reports.flatMap((r) => r.steps.filter((s) => s.golden));
  c3.push({
    line: `goldens inside the responses of the traces: ${traceGoldens.filter((s) => s.golden?.ok).length} of ${traceGoldens.length} within their class (${loadManifest(root).goldens.length} stored)`,
    status: traceGoldens.some((s) => !s.golden?.ok) ? 'failed' : 'met',
  });
  if (options.suites) {
    const packageReplays = accepted.some((x) => x.packageOnly)
      ? [
          'engine/packages/library-api/test/replay.test.ts',
          'engine/packages/jobs-api/test/replay.test.ts',
        ]
      : [];
    const pixelSuite = stepLists[0]!.suites['engine/conformance/pixels/cases.json']?.[0] ?? '';
    const cvSuite = stepLists[0]!.suites['engine/conformance/cv/cases.json']?.[0] ?? '';
    const files = [
      ...new Set([...stepFiles, ...acceptedTests, ...packageReplays, pixelSuite, cvSuite]),
    ]
      .filter(Boolean)
      .sort();
    const results = runSuites([...new Set([...files, ...codeTests])].sort(), repo);
    ran = new Map(results.map((r) => [r.file, r]));
    c3.push(...suiteItems(results.filter((r) => files.includes(r.file) || suiteFailed(r))));
    const caseNames = (rel: string): Record<string, string | undefined> =>
      Object.fromEntries(
        readJson<{ cases: { id: string; accepted?: string }[] }>(path.join(repo, rel)).cases.map(
          (k) => [k.id, k.accepted],
        ),
      );
    c3.push(
      ...acceptedItems(accepted, {
        staleIds: replayed.stale,
        results: ran,
        pixelCases: caseNames('engine/conformance/pixels/cases.json'),
        cvCases: caseNames('engine/conformance/cv/cases.json'),
        pixelSuite,
        cvSuite,
        packageReplays,
      }),
    );
  } else {
    c3.push({
      line: `golden suites and accepted-difference tests: not run (${stepFiles.length + acceptedTests.length} files; drop --no-suites)`,
      status: 'pending',
      owner: 'run without --no-suites',
    });
  }

  // The error codes are criterion 1's; the engine tests that hold the codes no trace can produce ran just above.
  const errorCodes = Object.keys(buildContract(root).codes);
  const traced = tracedCodes(
    await Promise.all(listTraces(root).map((n) => forBuild(loadTrace(root, n), root))),
  );
  c1.push(...codeItems(errorCodes, traced, codes, ran, owners.conformance));
  c1.push(await fuzzItem(root, options.target, { seed: FUZZ_SEED }));

  // Criterion 4: Playwright
  const c4 = playwrightItems(repo);

  const criteria: Criterion[] = [
    { id: 1, title: 'every trace replays, nothing differs outside accepted.json', items: c1 },
    {
      id: 2,
      title: 'engine/ line coverage',
      items: c2,
    },
    { id: 3, title: 'every golden is within its class (step by step)', items: c3 },
    {
      id: 4,
      title: 'Playwright: every test of the suite against the engine, twice',
      items: c4,
    },
  ];
  const report = { target: options.target, criteria };
  io.out(options.json ? JSON.stringify(report, null, 2) : formatFullReport(report));
  return reportExit(report, options.strict);
}

export async function recordCommand(
  root: string,
  options: { baseUrl: string; tokenFile: string; scenario?: string } & Oracle,
  io: Io,
): Promise<number> {
  const token = fs.readFileSync(options.tokenFile, 'utf8').trim();
  const names = options.scenario ? [options.scenario] : listScenarios(root);
  const origin = new URL(options.baseUrl);
  for (const name of names) {
    const client = connectServer(
      options.baseUrl,
      token,
      readToken(options.mainTokenFile) || developmentMainToken(token),
    );
    const { trace, goldens } = await recordScenario(loadScenario(root, name), {
      client,
      root,
      origins: [origin.origin, `http://localhost:${origin.port}`],
      dataDir: options.dataDir,
    });
    writeRecording(root, trace, goldens);
    io.out(`recorded ${name}: ${trace.steps.length} steps, ${goldens.length} goldens`);
  }
  return names.length ? 0 : 1;
}

export async function main(
  argv: string[],
  io: Io = consoleIo,
  root = defaultRoot(),
): Promise<number> {
  const [command, ...rest] = argv;
  const f = flags(rest);
  try {
    switch (command) {
      case 'check':
        return checkCommand(root, io);
      case 'replay':
        return await replayCommand(
          root,
          {
            target: f.get('target') ?? 'stub',
            trace: f.get('trace'),
            outDir: f.get('out') ?? path.join(os.tmpdir(), 'imageprep-conformance'),
            tokenFile: f.get('token-file'),
            mainTokenFile: f.get('main-token-file'),
            dataDir: f.get('data-dir'),
          },
          io,
        );
      case 'report':
        return await reportCommand(
          root,
          {
            target: f.get('target') ?? 'stub',
            strict: f.has('strict'),
            json: f.has('json'),
            suites: !f.has('no-suites'),
            outDir: f.get('out') ?? path.join(os.tmpdir(), 'imageprep-conformance'),
          },
          io,
        );
      case 'fuzz': {
        const item = await fuzzItem(root, f.get('target') ?? 'ts', {
          seed: Number(f.get('seed') ?? FUZZ_SEED),
          ...(f.has('runs') ? { runs: Number(f.get('runs')) } : {}),
          ...(f.has('show') ? { show: Number(f.get('show')) } : {}),
        });
        io.out(item.line);
        for (const d of item.detail ?? []) io.out(`  ${d}`);
        return item.status === 'met' ? 0 : 1;
      }
      case 'serve': {
        const tokenFile = f.get('token-file');
        const port = Number(f.get('port'));
        if (!tokenFile || !Number.isInteger(port) || port < 1)
          throw new Error('serve needs --port and --token-file');
        const stop = new AbortController();
        for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, () => stop.abort());
        return await serveCommand(
          { port, tokenFile, start: f.get('start') === 'desktop' ? 'desktop' : 'development' },
          io,
          stop.signal,
        );
      }
      case 'record': {
        const baseUrl = f.get('base-url');
        const tokenFile = f.get('token-file');
        if (!baseUrl || !tokenFile) throw new Error('record needs --base-url and --token-file');
        return await recordCommand(
          root,
          {
            baseUrl,
            tokenFile,
            scenario: f.get('scenario'),
            mainTokenFile: f.get('main-token-file'),
            dataDir: f.get('data-dir'),
          },
          io,
        );
      }
      default:
        io.err(
          'usage: conformance check | report [--target stub|ts] [--strict] [--json] [--no-suites] | replay [--target stub|ts|child:<file>] [--trace N] | record --base-url U --token-file F [--scenario N] | serve --port P --token-file F',
        );
        return 64;
    }
  } catch (error) {
    io.err(`conformance: ${(error as Error).message}`);
    return 1;
  }
}
