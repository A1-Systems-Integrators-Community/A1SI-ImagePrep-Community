// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The proof run's report: report.md (to read or publish), report.json (for tools) and report.html (with the contact
 * sheets), written into the run's folder when Playwright finishes. Built from the scenario records
 * (lib/recorder.ts) and Playwright's results, so a scenario that failed before it wrote a record still appears.
 */
import type { FullConfig, FullResult, Reporter, Suite, TestCase, TestResult } from '@playwright/test/reporter';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { LIBRARY_DIR, MANIFEST_DIR, PROFILE, REPO, machine } from './env';
import { everyItem, proofModule } from './module';
import { readRecords, type ScenarioRecord, type Status } from './recorder';

interface Outcome {
  id: string;
  title: string;
  status: Status;
  error?: string;
  ms: number;
}

const ICON: Record<Status, string> = { passed: 'PASS', failed: 'FAIL', skipped: 'SKIP', observed: 'SEEN', known: 'KNOWN' };

/** The report's groups, by the letter a scenario's id starts with. */
const { groups: OWN_GROUPS } = JSON.parse(fs.readFileSync(path.join(MANIFEST_DIR, 'index.json'), 'utf8')) as { groups: Record<string, string> };
const GROUPS: Record<string, string> = { ...OWN_GROUPS, ...proofModule.groups };
const groupOf = (id: string): string => GROUPS[id[0] ?? ''] ?? id;
const esc = (t: unknown): string => String(t ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const MB = (n: number): string => `${(n / 1e6).toFixed(1)} MB`;

function git(args: string[]): string {
  try {
    return execFileSync('git', args, { cwd: REPO, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

export default class ProofReporter implements Reporter {
  private outcomes = new Map<string, Outcome>();
  private started = Date.now();
  private dir = process.env.PROOF_RUN_DIR ?? '';

  onBegin(_config: FullConfig, _suite: Suite): void {
    this.started = Date.now();
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const [id = test.title] = test.title.split(' · ');
    const status: Status = result.status === 'skipped' ? 'skipped' : result.status === 'passed' ? 'passed' : 'failed';
    const error = result.errors.map((e) => (e.message ?? '').replace(/\u001b\[[0-9;]*m/g, '').split('\n').slice(0, 6).join(' ')).join(' | ');
    this.outcomes.set(id, { id, title: test.title.split(' · ').slice(1).join(' · ') || test.title, status, error: error || undefined, ms: result.duration });
  }

  onEnd(result: FullResult): void {
    // `--list` leaves no run folder (playwright.config.ts): nothing ran, so there is nothing to report.
    if (!this.dir || !fs.existsSync(this.dir)) return;
    const records = readRecords(this.dir);
    const byId = new Map(records.map((r) => [r.id, r]));
    // Playwright's verdict wins where it failed (a thrown error leaves no failed check behind).
    const rows: (ScenarioRecord & { error?: string })[] = [];
    for (const outcome of this.outcomes.values()) {
      const record = byId.get(outcome.id);
      if (record) {
        rows.push({ ...record, group: groupOf(record.id), status: outcome.status === 'failed' ? 'failed' : record.status === 'skipped' ? 'skipped' : record.status, error: outcome.error });
      } else {
        rows.push({ id: outcome.id, group: groupOf(outcome.id), title: outcome.title, status: outcome.status, startedAt: '', durationMs: outcome.ms, checks: [], metrics: {}, tables: [], notes: [], sheets: [], inputs: 0, outputs: 0, bytesIn: 0, bytesOut: 0, error: outcome.error });
      }
    }
    rows.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
    const report = this.build(rows, result);
    fs.writeFileSync(path.join(this.dir, 'report.json'), `${JSON.stringify(report.json, null, 2)}\n`);
    fs.writeFileSync(path.join(this.dir, 'report.md'), report.md);
    fs.writeFileSync(path.join(this.dir, 'report.html'), report.html);
    console.log(`\nProof report: ${path.join(this.dir, 'report.md')}`);
  }

  printsToStdio(): boolean {
    return false;
  }

  private build(rows: (ScenarioRecord & { error?: string })[], result: FullResult): { json: unknown; md: string; html: string } {
    const items = everyItem();
    const count = (s: Status): number => rows.filter((r) => r.status === s).length;
    const checks = rows.flatMap((r) => r.checks);
    const failedChecks = checks.filter((c) => !c.ok && !c.known);
    const knownChecks = checks.filter((c) => !c.ok && c.known);
    const images = rows.reduce((n, r) => n + r.inputs, 0);
    const outputs = rows.reduce((n, r) => n + r.outputs, 0);
    const bytesIn = rows.reduce((n, r) => n + r.bytesIn, 0);
    const bytesOut = rows.reduce((n, r) => n + r.bytesOut, 0);
    const commit = git(['rev-parse', '--short', 'HEAD']);
    const dirty = git(['status', '--porcelain', '--', 'engine', 'frontend', 'desktop']) ? ' (uncommitted changes)' : '';
    const appVersion = (() => {
      try {
        return (JSON.parse(fs.readFileSync(path.join(REPO, 'desktop', 'package.json'), 'utf8')) as { version: string }).version;
      } catch {
        return '?';
      }
    })();
    const env = machine();
    const missing = items.filter((i) => !i.present).map((i) => i.id);
    const byTier = new Map<string, { n: number; have: number; bytes: number }>();
    for (const i of items) {
      const key = `${i.tier}${i.derived ? ', derived' : ''}`;
      const row = byTier.get(key) ?? { n: 0, have: 0, bytes: 0 };
      row.n += 1;
      if (i.present) {
        row.have += 1;
        row.bytes += i.bytes;
      }
      byTier.set(key, row);
    }
    const formats = new Map<string, number>();
    for (const i of items.filter((x) => x.present)) formats.set(i.format, (formats.get(i.format) ?? 0) + 1);
    const groups = Object.values(GROUPS).filter((g) => rows.some((r) => r.group === g));

    const L: string[] = [];
    L.push(`# Proof run ${path.basename(this.dir)}`, '');
    const headline = count('passed') + count('known') === 0 && count('failed') === 0 ? 'NOTHING RAN' : result.status === 'passed' ? (count('known') ? 'ALL PASSED, WITH OPEN FINDINGS' : 'ALL PASSED') : result.status === 'failed' ? 'FAILURES' : result.status.toUpperCase();
    L.push(`**${headline}**: ${count('passed')} scenarios passed, ${count('failed')} failed, ${count('known')} reproduce a known open finding, ${count('skipped')} skipped; ${checks.length - failedChecks.length - knownChecks.length} of ${checks.length} checks held${knownChecks.length ? ` (${knownChecks.length} fail on a known open finding)` : ''}.`, '');
    L.push('| | |', '| - | - |');
    L.push(`| Profile | ${PROFILE} |`, `| Date | ${new Date(this.started).toISOString()} |`, `| Duration | ${Math.round((Date.now() - this.started) / 60000)} min |`);
    L.push(`| App | version ${appVersion}, commit ${commit || 'unknown'}${dirty} |`, `| Machine | ${env.os}; ${env.cpu}; ${env.memoryGiB} GiB; Node ${env.node} (the engine runs the pinned Node) |`);
    L.push(`| Work done | ${images} images and ${outputs} outputs processed (${MB(bytesIn)} in, ${MB(bytesOut)} out) |`);
    L.push(`| Library | ${items.length - missing.length} of ${items.length} items present; ${formats.size} formats: ${[...formats].sort().map(([f, n]) => `${f} ${n}`).join(', ')} |`, '');

    L.push('## Results by group', '', '| Group | Scenarios | Passed | Failed | Known | Skipped | Checks | Images | Outputs | Time |', '| ----- | --------- | ------ | ------ | ----- | ------- | ------ | ------ | ------- | ---- |');
    for (const g of groups) {
      const rs = rows.filter((r) => r.group === g);
      L.push(`| ${g} | ${rs.length} | ${rs.filter((r) => r.status === 'passed').length} | ${rs.filter((r) => r.status === 'failed').length} | ${rs.filter((r) => r.status === 'known').length} | ${rs.filter((r) => r.status === 'skipped').length} | ${rs.reduce((n, r) => n + r.checks.length, 0)} | ${rs.reduce((n, r) => n + r.inputs, 0)} | ${rs.reduce((n, r) => n + r.outputs, 0)} | ${Math.round(rs.reduce((n, r) => n + r.durationMs, 0) / 1000)} s |`);
    }
    L.push('');

    L.push('## Scenarios', '', '| | Id | Scenario | In | Out | Time | Checks |', '| - | -- | -------- | -- | --- | ---- | ------ |');
    for (const r of rows) {
      const ok = r.checks.filter((c) => c.ok).length;
      L.push(`| ${ICON[r.status]} | ${r.id} | ${esc(r.title)} | ${r.inputs} | ${r.outputs} | ${(r.durationMs / 1000).toFixed(1)} s | ${ok}/${r.checks.length} |`);
    }
    L.push('');

    const failed = rows.filter((r) => r.status === 'failed');
    if (failed.length) {
      L.push('## Failures', '');
      for (const r of failed) {
        L.push(`### ${r.id} ${r.title}`, '');
        const bad = r.checks.filter((c) => !c.ok);
        for (const c of bad.slice(0, 25)) L.push(`- ${c.item ? `\`${c.item}\`: ` : ''}${esc(c.name)}${c.detail ? ` (${esc(c.detail)})` : ''}`);
        if (bad.length > 25) L.push(`- ... and ${bad.length - 25} more`);
        if (r.error && bad.length === 0) L.push(`- ${esc(r.error).slice(0, 600)}`);
        L.push('');
      }
    }

    const known = rows.filter((r) => r.status === 'known');
    if (known.length) {
      L.push('## Known open findings', '', 'These scenarios reproduce a gap in the app that is known. They do not fail the run; when the gap is closed they fail until the finding is.', '');
      for (const r of known) {
        L.push(`### ${r.finding ?? 'finding'}: ${r.id} ${r.title}`, '');
        for (const c of r.checks.filter((x) => !x.ok).slice(0, 25)) L.push(`- ${c.item ? `\`${c.item}\`: ` : ''}${esc(c.name)}${c.detail ? ` (${esc(c.detail)})` : ''}`);
        L.push('');
      }
    }

    L.push('## Evidence', '');
    for (const r of rows.filter((x) => x.status !== 'skipped')) {
      const interesting = Object.keys(r.metrics).length > 1 || r.tables.length > 0 || r.notes.length > 0 || r.sheets.length > 0;
      if (!interesting) continue;
      L.push(`### ${r.id} ${r.title}`, '');
      const metrics = Object.entries(r.metrics).filter(([k]) => k !== 'profile');
      if (metrics.length) L.push(metrics.map(([k, v]) => `${k}: **${v}**`).join(' · '), '');
      for (const t of r.tables) {
        L.push(`**${t.title}**`, '', `| ${t.columns.join(' | ')} |`, `| ${t.columns.map(() => '--').join(' | ')} |`);
        for (const row of t.rows) L.push(`| ${row.map(esc).join(' | ')} |`);
        if (t.note) L.push('', `_${t.note}_`);
        L.push('');
      }
      for (const n of r.notes) L.push(`- ${esc(n)}`);
      if (r.notes.length) L.push('');
      for (const s of r.sheets) L.push(`![before and after](${s})`, '');
    }

    L.push('## Library inventory', '', '| Tier | Present | Total | Size |', '| ---- | ------- | ----- | ---- |');
    for (const [key, row] of [...byTier].sort()) L.push(`| ${key} | ${row.have} | ${row.n} | ${MB(row.bytes)} |`);
    if (missing.length) L.push('', `Missing from the library (not built or fetched): ${missing.slice(0, 40).join(', ')}${missing.length > 40 ? `, and ${missing.length - 40} more` : ''}.`);
    L.push('', `Library folder: \`${LIBRARY_DIR}\`; manifests: \`${MANIFEST_DIR}\`. See e2e/proofs/README.md for what each tier is for.`, '');

    const md = `${L.join('\n')}\n`;
    const html = `<!doctype html><meta charset="utf-8"><title>Proof run ${path.basename(this.dir)}</title><style>body{font:14px/1.45 system-ui,sans-serif;max-width:1100px;margin:2rem auto;padding:0 1rem;color:#1b1b1b}table{border-collapse:collapse;margin:.6rem 0}td,th{border:1px solid #ccc;padding:.2rem .5rem;text-align:left}img{max-width:100%;border:1px solid #ddd}code{background:#f2f2f2;padding:0 .25rem}h3{margin-top:1.6rem}</style><pre style="white-space:pre-wrap;font:inherit">${md.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/!\[before and after\]\(([^)]+)\)/g, (_m, p: string) => `</pre><img src="${p}"><pre style="white-space:pre-wrap;font:inherit">`)}</pre>`;
    return {
      json: { run: path.basename(this.dir), profile: PROFILE, startedAt: new Date(this.started).toISOString(), app: { version: appVersion, commit, dirty: Boolean(dirty) }, machine: env, summary: { passed: count('passed'), failed: count('failed'), known: count('known'), skipped: count('skipped'), checks: checks.length, checksFailed: failedChecks.length, checksKnown: knownChecks.length, images, outputs, bytesIn, bytesOut }, scenarios: rows },
      md,
      html,
    };
  }
}
