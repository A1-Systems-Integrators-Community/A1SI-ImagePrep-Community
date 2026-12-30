// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Comprehensive Playwright reporter for A1SI-ImagePrep-Community.
 *
 * Three artifacts per run, all under e2e/test-reports/:
 *   1. live.log    — append-only stream (`tail -f` friendly)
 *   2. results.json — full structured results (final, written once)
 *   3. report.md    — **live-updating** human-readable report.
 *
 * report.md updates after every test completes. Open it in VS Code's
 * Markdown Preview before starting the run and it will live-refresh as
 * tests pass/fail. Writes are atomic (tmp + rename) so the editor never
 * sees a partial file.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestResult,
  TestStep,
} from '@playwright/test/reporter';
import { STACK } from '../helpers/stack';

/** Which stack the run tested, in every artifact (there is one stack today, `dev`). */
const STACK_LABEL = `${STACK.name} (${STACK.frontendUrl})`;
/** The API's git_sha, which global setup (same process, before onBegin) reads from /health/. */
const apiCommit = (): string => process.env.E2E_API_GIT_SHA || 'unknown';

interface StepRecord {
  title: string;
  category: string;
  durationMs: number;
  error?: string;
}

interface TestRecord {
  testId: string;
  specFile: string;
  describePath: string[];
  title: string;
  fullTitle: string;
  status: 'pending' | 'running' | 'passed' | 'failed' | 'timedOut' | 'skipped' | 'interrupted';
  expectedStatus: TestCase['expectedStatus'];
  isFlaky: boolean;
  retry: number;
  durationMs: number;
  startTime: string;
  steps: StepRecord[];
  expectations: string[];
  error?: string;
  errorLocation?: string;
  attachments: { name: string; path?: string; contentType: string }[];
  stdout: string[];
  stderr: string[];
}

const REPORT_DIR = path.resolve(process.cwd(), 'test-reports');

function ensureDir(p: string): void {
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
}

function fmtDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(2)}s`;
  const m = Math.floor(ms / 60000);
  const s = ((ms % 60000) / 1000).toFixed(1);
  return `${m}m${s}s`;
}

function statusEmoji(status: TestRecord['status']): string {
  switch (status) {
    case 'pending':     return '⏳';
    case 'running':     return '🔄';
    case 'passed':      return '✅';
    case 'failed':      return '❌';
    case 'timedOut':    return '⏰';
    case 'skipped':     return '⏭️';
    case 'interrupted': return '🛑';
    default:            return '❔';
  }
}

function statusText(status: TestRecord['status']): string {
  switch (status) {
    case 'pending':     return 'PENDING';
    case 'running':     return 'RUNNING';
    case 'passed':      return 'PASS';
    case 'failed':      return 'FAIL';
    case 'timedOut':    return 'TIMEOUT';
    case 'skipped':     return 'SKIP';
    case 'interrupted': return 'INTERRUPTED';
    default:            return status;
  }
}

function escapeMd(s: string): string {
  return s.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

/**
 * Atomic file write: write to a sibling `.tmp` file then rename, so
 * readers (like VS Code's file watcher) never see a half-written file.
 */
function writeFileAtomic(targetPath: string, content: string): void {
  const tmp = targetPath + '.tmp';
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, targetPath);
}

/**
 * Move any prior run's artifacts from REPORT_DIR/ into
 * REPORT_DIR/history/<timestamp>/ before the next run overwrites them.
 *
 * Timestamp comes from the prior results.json's startTime so the
 * history dir name reflects when that run actually started. If
 * results.json is missing or unparseable, falls back to "now-orphan"
 * so even partial prior runs get preserved.
 *
 * Safe to call when nothing exists — it just no-ops.
 */
function archivePriorRunIfAny(): void {
  const reportMd     = path.join(REPORT_DIR, 'report.md');
  const resultsJson  = path.join(REPORT_DIR, 'results.json');
  const liveLog      = path.join(REPORT_DIR, 'live.log');
  const playwrightHtml = path.join(REPORT_DIR, 'playwright-html');
  const historyDir   = path.join(REPORT_DIR, 'history');

  const hasAny =
    fs.existsSync(reportMd) ||
    fs.existsSync(resultsJson) ||
    fs.existsSync(liveLog) ||
    fs.existsSync(playwrightHtml);
  if (!hasAny) return;

  let ts = '';
  try {
    if (fs.existsSync(resultsJson)) {
      const parsed = JSON.parse(fs.readFileSync(resultsJson, 'utf8'));
      if (parsed?.startTime) {
        const d = new Date(parsed.startTime);
        if (!Number.isNaN(d.getTime())) {
          const pad = (n: number) => String(n).padStart(2, '0');
          ts = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
        }
      }
    }
  } catch {
    // fall through to orphan timestamp
  }
  if (!ts) {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    ts = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}-orphan`;
  }

  // If the same timestamp slot already exists (two runs in the same second,
  // or a retry), append a numeric suffix so we never clobber an archive.
  fs.mkdirSync(historyDir, { recursive: true });
  let archiveDir = path.join(historyDir, ts);
  let suffix = 1;
  while (fs.existsSync(archiveDir)) {
    archiveDir = path.join(historyDir, `${ts}-${suffix++}`);
  }
  fs.mkdirSync(archiveDir, { recursive: true });

  for (const f of ['report.md', 'results.json', 'live.log']) {
    const src = path.join(REPORT_DIR, f);
    if (fs.existsSync(src)) {
      fs.renameSync(src, path.join(archiveDir, f));
    }
  }
  if (fs.existsSync(playwrightHtml)) {
    fs.renameSync(playwrightHtml, path.join(archiveDir, 'playwright-html'));
  }
}

class ComprehensiveReporter implements Reporter {
  private liveStream!: fs.WriteStream;
  private startedAt = Date.now();
  private startWall = '';
  private projectsLabel = '';
  private workers = 1;

  /** Every planned test, keyed by Playwright's test.id. Mutated as tests complete. */
  private allTests = new Map<string, TestRecord>();

  /** Test IDs in the order Playwright will execute them — preserves the report order. */
  private testOrder: string[] = [];

  onBegin(config: FullConfig, suite: Suite): void {
    ensureDir(REPORT_DIR);

    // Archive any prior run's artifacts to history/<timestamp>/ BEFORE we
    // start writing new files. This lives in the reporter (not the wrapper
    // script) so the guarantee holds however the suite is invoked —
    // `make test-e2e`, `make test-e2e-report`, `npx playwright test`, or
    // any other path through Playwright.
    archivePriorRunIfAny();

    const liveLogPath = path.join(REPORT_DIR, 'live.log');
    this.liveStream = fs.createWriteStream(liveLogPath, { flags: 'w' });
    this.startedAt = Date.now();
    this.startWall = new Date().toISOString();
    this.projectsLabel = config.projects.map((p) => p.name).join(', ');
    this.workers = config.workers;

    // Pre-populate every planned test as PENDING.
    for (const test of suite.allTests()) {
      const ancestors = this.collectAncestorTitles(test);
      const specFile = path.relative(process.cwd(), test.location.file);
      const record: TestRecord = {
        testId: test.id,
        specFile,
        describePath: ancestors,
        title: test.title,
        fullTitle: [...ancestors, test.title].join(' › '),
        status: 'pending',
        expectedStatus: test.expectedStatus,
        isFlaky: false,
        retry: 0,
        durationMs: 0,
        startTime: '',
        steps: [],
        expectations: [],
        attachments: [],
        stdout: [],
        stderr: [],
      };
      this.allTests.set(test.id, record);
      this.testOrder.push(test.id);
    }

    // Live log header
    this.writeLive(`# A1SI-ImagePrep-Community E2E run`);
    this.writeLive(`Started: ${this.startWall}`);
    this.writeLive(`Stack: ${STACK_LABEL}   API commit: ${apiCommit()}`);
    this.writeLive(`Projects: ${this.projectsLabel}   Workers: ${this.workers}   Planned tests: ${this.allTests.size}`);
    this.writeLive(`Live log: ${liveLogPath}`);
    this.writeLive(``);
    this.writeLive(`status   duration  spec :: full title`);
    this.writeLive(`-`.repeat(80));

    // Write the initial report.md (all PENDING). VS Code's Markdown Preview will
    // pick this up as the starting state and refresh as we update.
    this.writeReport({ inProgress: true });
  }

  onTestBegin(test: TestCase): void {
    const r = this.allTests.get(test.id);
    if (r && r.status === 'pending') {
      r.status = 'running';
      r.startTime = new Date().toISOString();
      this.writeReport({ inProgress: true });
    }
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const ancestors = this.collectAncestorTitles(test);
    const specFile = path.relative(process.cwd(), test.location.file);

    const expectations = result.steps
      .filter((s) => s.category === 'expect')
      .map((s) => s.title);

    const steps: StepRecord[] = result.steps.map((s) => ({
      title: s.title,
      category: s.category,
      durationMs: s.duration,
      error: s.error?.message,
    }));

    const record: TestRecord = {
      testId: test.id,
      specFile,
      describePath: ancestors,
      title: test.title,
      fullTitle: [...ancestors, test.title].join(' › '),
      status: result.status,
      expectedStatus: test.expectedStatus,
      isFlaky: result.retry > 0 && result.status === 'passed',
      retry: result.retry,
      durationMs: result.duration,
      startTime: result.startTime.toISOString(),
      steps,
      expectations,
      error: result.error?.message,
      errorLocation: result.error?.location
        ? `${path.relative(process.cwd(), result.error.location.file)}:${result.error.location.line}`
        : undefined,
      attachments: result.attachments.map((a) => ({
        name: a.name,
        path: a.path ? path.relative(process.cwd(), a.path) : undefined,
        contentType: a.contentType,
      })),
      stdout: result.stdout.map(String),
      stderr: result.stderr.map(String),
    };
    this.allTests.set(test.id, record);

    // Live log line
    const badge = statusText(record.status).padEnd(8);
    const dur = fmtDuration(record.durationMs).padStart(9);
    this.writeLive(`${badge} ${dur}  ${specFile} :: ${record.fullTitle}`);
    if (record.status === 'failed' || record.status === 'timedOut') {
      if (record.error) {
        const firstLine = record.error.split('\n')[0];
        this.writeLive(`         └─ ${firstLine}`);
      }
    }

    // Live-update report.md
    this.writeReport({ inProgress: true });
  }

  async onEnd(result: FullResult): Promise<void> {
    const endedAt = Date.now();
    const totalDuration = endedAt - this.startedAt;
    const endWall = new Date().toISOString();

    const totals = this.computeTotals(result);

    this.writeLive(``);
    this.writeLive(`-`.repeat(80));
    this.writeLive(`Finished: ${endWall}`);
    this.writeLive(`Result: ${result.status.toUpperCase()}   Duration: ${fmtDuration(totalDuration)}`);
    this.writeLive(`Passed: ${totals.passed}  Failed: ${totals.failed}  Skipped: ${totals.skipped}  Flaky: ${totals.flaky}  Timed-out: ${totals.timedOut}  Interrupted: ${totals.interrupted}`);

    // JSON
    const jsonPath = path.join(REPORT_DIR, 'results.json');
    writeFileAtomic(
      jsonPath,
      JSON.stringify(
        {
          startTime: this.startWall,
          endTime: endWall,
          stack: STACK.name,
          frontendUrl: STACK.frontendUrl,
          apiGitSha: apiCommit(),
          durationMs: totalDuration,
          status: result.status,
          totals,
          tests: Array.from(this.allTests.values()),
        },
        null,
        2,
      ),
    );

    // Final report.md (with summary section now that we know totals/duration)
    this.writeReport({ inProgress: false, endWall, totalDuration, overallStatus: result.status });

    this.writeLive(``);
    this.writeLive(`Wrote: ${jsonPath}`);
    this.writeLive(`Wrote: ${path.join(REPORT_DIR, 'report.md')}`);
    this.liveStream.end();
  }

  // ── helpers ───────────────────────────────────────────────────────────

  private writeLive(line: string): void {
    this.liveStream.write(line + '\n');
  }

  private collectAncestorTitles(test: TestCase): string[] {
    const titles: string[] = [];
    let suite: Suite | undefined = test.parent;
    while (suite) {
      if (suite.title) titles.unshift(suite.title);
      suite = suite.parent;
    }
    return titles;
  }

  /**
   * For each skipped test, find its most likely cascade root: the most recent
   * failed or timed-out test in the same spec file whose describePath is a
   * prefix of (or equal to) the skipped test's describePath. That's how
   * `test.describe.serial()` cascades behave in Playwright.
   *
   * Returns Map<skippedTestId, { cascadeFromId, reason }>. Tests with no
   * resolvable root are absent from the map.
   */
  private computeSkipReasons(): Map<string, { cascadeFromId?: string; reason: string }> {
    const result = new Map<string, { cascadeFromId?: string; reason: string }>();
    // Index ordering for "most recent" lookup
    const orderIdx = new Map<string, number>();
    this.testOrder.forEach((id, i) => orderIdx.set(id, i));

    for (const id of this.testOrder) {
      const t = this.allTests.get(id);
      if (!t || t.status !== 'skipped') continue;

      // Walk backward looking for a failure in the same spec with overlapping describe path
      let cascadeFromId: string | undefined;
      const myIdx = orderIdx.get(id)!;
      for (let i = myIdx - 1; i >= 0; i--) {
        const cand = this.allTests.get(this.testOrder[i]);
        if (!cand) continue;
        if (cand.specFile !== t.specFile) continue; // different spec — stop looking
        if (cand.status === 'failed' || cand.status === 'timedOut') {
          // Same-spec prior failure — is it in a serial cascade with us?
          // Heuristic: if the failed test's describePath is a prefix of (or equal to) ours, treat as cascade.
          const a = cand.describePath;
          const b = t.describePath;
          const prefixMatches =
            a.length <= b.length && a.every((seg, k) => seg === b[k]);
          if (prefixMatches) {
            cascadeFromId = cand.testId;
            break;
          }
        }
      }

      if (cascadeFromId) {
        result.set(id, { cascadeFromId, reason: 'serial-cascade' });
      } else {
        result.set(id, { reason: 'no preceding failure — explicit skip or hook' });
      }
    }
    return result;
  }

  private computeTotals(result?: FullResult) {
    const r = Array.from(this.allTests.values());
    const completed = r.filter((x) => x.status !== 'pending' && x.status !== 'running');
    return {
      total: r.length,
      pending: r.filter((x) => x.status === 'pending').length,
      running: r.filter((x) => x.status === 'running').length,
      completed: completed.length,
      passed: completed.filter((x) => x.status === 'passed' && !x.isFlaky).length,
      flaky: completed.filter((x) => x.isFlaky).length,
      failed: completed.filter((x) => x.status === 'failed').length,
      timedOut: completed.filter((x) => x.status === 'timedOut').length,
      skipped: completed.filter((x) => x.status === 'skipped').length,
      interrupted: completed.filter((x) => x.status === 'interrupted').length,
      overallStatus: result?.status ?? 'in-progress',
    };
  }

  private writeReport(opts: {
    inProgress: boolean;
    endWall?: string;
    totalDuration?: number;
    overallStatus?: string;
  }): void {
    const totals = this.computeTotals();
    const elapsedMs = Date.now() - this.startedAt;
    const lines: string[] = [];

    // ── Header ──
    lines.push(`# A1SI-ImagePrep-Community E2E Test Report`);
    lines.push(``);
    lines.push(`> **${opts.inProgress ? '🔄 IN PROGRESS' : '🏁 FINISHED'}** — auto-updates after every test. Refresh VS Code Markdown Preview to see live changes.`);
    lines.push(``);
    lines.push(`**Started:** ${this.startWall}  `);
    if (opts.inProgress) {
      lines.push(`**Elapsed:** ${fmtDuration(elapsedMs)}  `);
    } else {
      lines.push(`**Finished:** ${opts.endWall ?? '—'}  `);
      lines.push(`**Total duration:** ${fmtDuration(opts.totalDuration ?? elapsedMs)}  `);
    }
    lines.push(`**Stack:** ${STACK_LABEL} · **API commit:** ${apiCommit()}  `);
    lines.push(`**Projects:** ${this.projectsLabel} · **Workers:** ${this.workers}`);
    if (!opts.inProgress) {
      lines.push(`**Overall result:** \`${(opts.overallStatus ?? 'unknown').toUpperCase()}\``);
    }
    lines.push(``);

    // ── Summary section ──
    lines.push(`## Summary`);
    lines.push(``);
    const progressDone = totals.completed;
    const progressTotal = totals.total;
    const progressPct = progressTotal ? Math.round((progressDone / progressTotal) * 100) : 0;
    const barWidth = 30;
    const filled = Math.round((progressPct / 100) * barWidth);
    const bar = '█'.repeat(filled) + '░'.repeat(barWidth - filled);
    lines.push(`**Progress:** \`${bar}\` ${progressDone}/${progressTotal} (${progressPct}%)`);
    lines.push(``);

    lines.push(`| Metric | Count |`);
    lines.push(`|---|---:|`);
    lines.push(`| Total planned | ${totals.total} |`);
    lines.push(`| ⏳ Pending | ${totals.pending} |`);
    lines.push(`| 🔄 Running | ${totals.running} |`);
    lines.push(`| ✅ Passed | ${totals.passed} |`);
    lines.push(`| ❌ Failed | ${totals.failed} |`);
    lines.push(`| ⏰ Timed out | ${totals.timedOut} |`);
    lines.push(`| ⏭️ Skipped | ${totals.skipped} |`);
    lines.push(`| 🛑 Interrupted | ${totals.interrupted} |`);
    lines.push(`| 🔁 Flaky (passed on retry) | ${totals.flaky} |`);
    const passRate = totals.completed
      ? ((totals.passed / totals.completed) * 100).toFixed(1)
      : '0.0';
    lines.push(`| **Pass rate (of completed)** | ${passRate}% |`);
    lines.push(``);

    // Slowest 10 (only meaningful after some tests have run)
    const completed = Array.from(this.allTests.values()).filter(
      (t) => t.status !== 'pending' && t.status !== 'running',
    );
    if (completed.length >= 3) {
      const slowest = [...completed].sort((a, b) => b.durationMs - a.durationMs).slice(0, 10);
      lines.push(`### Slowest 10`);
      lines.push(``);
      lines.push(`| Duration | Spec | Test |`);
      lines.push(`|---:|---|---|`);
      for (const t of slowest) {
        lines.push(`| ${fmtDuration(t.durationMs)} | \`${t.specFile}\` | ${escapeMd(t.fullTitle)} |`);
      }
      lines.push(``);
    }

    // Failures by spec
    const failed = completed.filter((t) => t.status === 'failed' || t.status === 'timedOut');
    if (failed.length) {
      lines.push(`### Failures by spec file`);
      lines.push(``);
      lines.push(`| Spec | Failures |`);
      lines.push(`|---|---:|`);
      const bySpec = new Map<string, number>();
      for (const f of failed) bySpec.set(f.specFile, (bySpec.get(f.specFile) ?? 0) + 1);
      const rows = [...bySpec.entries()].sort((a, b) => b[1] - a[1]);
      for (const [spec, count] of rows) lines.push(`| \`${spec}\` | ${count} |`);
      lines.push(``);
    }

    // ── Skip reason analysis ──
    // Playwright doesn't record an explicit skip reason on each test, but most
    // skips in this suite are `test.describe.serial()` cascades after an
    // earlier failure. We attribute each skipped test to its likely cascade
    // root (the most recent failed/timed-out test in the same spec that shares
    // a describePath prefix).
    const skippedTests = completed.filter((t) => t.status === 'skipped');
    if (skippedTests.length) {
      const skipReasons = this.computeSkipReasons();
      lines.push(`### Skipped Tests Analysis`);
      lines.push(``);
      lines.push(`Playwright skips a test when (a) an earlier test in a \`test.describe.serial()\` block failed, (b) a \`beforeAll\` hook threw, or (c) the test calls \`test.skip()\` explicitly. Below: every skipped test grouped by its likely cascade root.`);
      lines.push(``);

      // Group skipped tests by their cascade root testId
      const byRoot = new Map<string | '__no_root__', { rootRec?: TestRecord; skips: TestRecord[] }>();
      for (const s of skippedTests) {
        const info = skipReasons.get(s.testId);
        const key = info?.cascadeFromId ?? '__no_root__';
        let bucket = byRoot.get(key);
        if (!bucket) {
          const rootRec = info?.cascadeFromId ? this.allTests.get(info.cascadeFromId) : undefined;
          bucket = { rootRec, skips: [] };
          byRoot.set(key, bucket);
        }
        bucket.skips.push(s);
      }

      // Sort buckets so the largest cascades come first
      const buckets = [...byRoot.entries()].sort((a, b) => b[1].skips.length - a[1].skips.length);
      for (const [key, { rootRec, skips }] of buckets) {
        if (key === '__no_root__' || !rootRec) {
          lines.push(`<details>`);
          lines.push(`<summary>⏭️ <b>Unattributed skips</b> — ${skips.length} test(s) skipped with no preceding failure in their spec (explicit \`test.skip()\`, hook failure, or unknown)</summary>`);
          lines.push(``);
          for (const s of skips) {
            lines.push(`- \`${s.specFile}\` › ${escapeMd(s.fullTitle)}`);
          }
          lines.push(``);
          lines.push(`</details>`);
          lines.push(``);
          continue;
        }
        const rootStatus = statusEmoji(rootRec.status);
        const rootSt = statusText(rootRec.status);
        lines.push(`<details>`);
        lines.push(`<summary>${rootStatus} <b>${rootSt}</b> in \`${rootRec.specFile}\` caused <b>${skips.length}</b> skip(s) downstream — ${escapeMd(rootRec.fullTitle)}</summary>`);
        lines.push(``);
        lines.push(`**Cascade root error:**`);
        lines.push(``);
        lines.push('```');
        lines.push((rootRec.error ?? '(no error message)').split('\n').slice(0, 3).join('\n').slice(0, 600));
        lines.push('```');
        lines.push(``);
        lines.push(`**Skipped because of this failure:**`);
        lines.push(``);
        for (const s of skips) {
          lines.push(`- ${escapeMd(s.fullTitle)}`);
        }
        lines.push(``);
        lines.push(`</details>`);
        lines.push(``);
      }
    }

    // ── Detailed Results ──
    lines.push(`## Detailed Results`);
    lines.push(``);
    lines.push(`Every test case in execution order. Pending tests show \`⏳ PENDING\`; once each test completes its row updates with status + duration. Click a failing test to expand details + the paths of its screenshot and recording.`);
    lines.push(``);

    const bySpec = new Map<string, TestRecord[]>();
    for (const id of this.testOrder) {
      const r = this.allTests.get(id);
      if (!r) continue;
      const arr = bySpec.get(r.specFile) ?? [];
      arr.push(r);
      bySpec.set(r.specFile, arr);
    }

    const specOrder = [...bySpec.keys()].sort();
    for (const spec of specOrder) {
      const tests = bySpec.get(spec)!;
      const passN = tests.filter((t) => t.status === 'passed').length;
      const failN = tests.filter((t) => t.status === 'failed' || t.status === 'timedOut').length;
      const skipN = tests.filter((t) => t.status === 'skipped').length;
      const pendN = tests.filter((t) => t.status === 'pending').length;
      const runN  = tests.filter((t) => t.status === 'running').length;
      const parts: string[] = [];
      if (passN) parts.push(`${passN} ✅`);
      if (failN) parts.push(`${failN} ❌`);
      if (skipN) parts.push(`${skipN} ⏭️`);
      if (pendN) parts.push(`${pendN} ⏳`);
      if (runN)  parts.push(`${runN} 🔄`);
      lines.push(`### \`${spec}\` — ${parts.join(', ') || 'no tests'}`);
      lines.push(``);

      for (const t of tests) {
        const emoji = statusEmoji(t.status);
        const stTxt = statusText(t.status);
        const durTxt = t.durationMs ? ` _(${fmtDuration(t.durationMs)}${t.retry > 0 ? `, retry ${t.retry}` : ''})_` : '';
        // For pending/running, render a simple line. For completed, render <details> for full info.
        if (t.status === 'pending' || t.status === 'running') {
          lines.push(`- ${emoji} **${stTxt}** ${escapeMd(t.fullTitle)}`);
          continue;
        }

        lines.push(`<details>`);
        lines.push(`<summary>${emoji} <b>${stTxt}</b> ${escapeMd(t.fullTitle)}${durTxt}</summary>`);
        lines.push(``);

        if (t.expectations.length) {
          lines.push(`**Expectations evaluated (${t.expectations.length}):**`);
          lines.push(``);
          for (const e of t.expectations) lines.push(`- ${escapeMd(e)}`);
          lines.push(``);
        }

        const nonExpect = t.steps.filter((s) => s.category !== 'expect' && s.category !== 'hook');
        if (nonExpect.length) {
          lines.push(`**Actions performed:**`);
          lines.push(``);
          for (const s of nonExpect) {
            lines.push(`- \`${s.category}\` ${escapeMd(s.title)} _(${fmtDuration(s.durationMs)})_`);
          }
          lines.push(``);
        }

        if (t.status === 'failed' || t.status === 'timedOut') {
          lines.push(`**Error:**`);
          lines.push(``);
          lines.push('```');
          lines.push((t.error ?? '(no error message)').slice(0, 1500));
          lines.push('```');
          if (t.errorLocation) {
            lines.push(``);
            lines.push(`Location: \`${t.errorLocation}\``);
          }
          if (t.attachments.length) {
            lines.push(``);
            lines.push(`**Attachments:**`);
            lines.push(``);
            for (const a of t.attachments) {
              if (a.path) lines.push(`- ${a.name} (${a.contentType}): \`${a.path}\``);
              else lines.push(`- ${a.name} (${a.contentType})`);
            }
          }
        }

        lines.push(``);
        lines.push(`</details>`);
        lines.push(``);
      }
    }

    lines.push(``);
    lines.push(`---`);
    lines.push(`Report generated by \`e2e/reporters/comprehensive-reporter.ts\``);
    lines.push(``);

    writeFileAtomic(path.join(REPORT_DIR, 'report.md'), lines.join('\n'));
  }
}

export default ComprehensiveReporter;
