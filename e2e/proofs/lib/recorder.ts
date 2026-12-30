// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Each scenario writes one record of what it did and measured (checks, metrics, tables, contact sheets) to the run's
 * records.jsonl. Playwright restarts its worker after a failed test, so nothing lives in memory between tests: the
 * report (lib/proof-reporter.ts) is built from this file and Playwright's own results.
 */
import { expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { runDir } from './env';

export interface Check {
  name: string;
  ok: boolean;
  detail?: string;
  /** The library item the check is about, when it is about one. */
  item?: string;
  /** Failed on a known open finding (`Recorder.known`): recorded, listed in the report, not a failure of the run. */
  known?: boolean;
}

export interface Table {
  title: string;
  columns: string[];
  rows: (string | number)[][];
  note?: string;
}

export type Status = 'passed' | 'failed' | 'skipped' | 'observed' | 'known';

export interface ScenarioRecord {
  id: string;
  group: string;
  title: string;
  status: Status;
  startedAt: string;
  durationMs: number;
  checks: Check[];
  metrics: Record<string, number | string>;
  tables: Table[];
  notes: string[];
  sheets: string[];
  inputs: number;
  outputs: number;
  bytesIn: number;
  bytesOut: number;
  jobId?: string;
  options?: Record<string, unknown>;
  /** The open finding this scenario reproduces, when it does. */
  finding?: string;
}

export const fmt = (n: number, digits = 2): string => (Number.isFinite(n) ? n.toFixed(digits) : String(n));

export class Recorder {
  readonly record: ScenarioRecord;
  private started = Date.now();
  private done = false;
  /** Set by `skip`: the proof had nothing to run on. */
  skipReason: string | null = null;
  private finding: string | null = null;
  private findingChecks: RegExp | null = null;

  constructor(
    readonly id: string,
    readonly group: string,
    readonly title: string,
  ) {
    this.record = {
      id,
      group,
      title,
      status: 'passed',
      startedAt: new Date().toISOString(),
      durationMs: 0,
      checks: [],
      metrics: {},
      tables: [],
      notes: [],
      sheets: [],
      inputs: 0,
      outputs: 0,
      bytesIn: 0,
      bytesOut: 0,
    };
  }

  /**
   * Declares that this scenario reproduces an open finding (a gap in the app that is known, by its number), as evidence of it:
   * its failed checks are recorded and shown under "Known open findings", and do not fail the run. When every check
   * holds, the finding no longer reproduces and the scenario fails until this call is removed and the finding closed.
   * `checks` limits that to the checks whose name matches it: any other check that fails is a failure as usual.
   */
  known(finding: string, text: string, checks?: RegExp): void {
    this.finding = finding;
    this.findingChecks = checks ?? null;
    this.record.finding = finding;
    this.record.notes.push(`Open finding ${finding}: ${text}`);
  }

  /** The proof itself stopped (an error in the harness or the engine, not a result): always a failure, even under a known finding. */
  broke(error: unknown): void {
    const detail = error instanceof Error ? error.message.split('\n').slice(0, 3).join(' ') : String(error);
    this.record.checks.push({ name: 'the proof ran to its end', ok: false, detail });
    expect.soft(false, `the proof ran to its end (${detail})`).toBe(true);
  }

  /** One check. A failed check fails the test (a soft expectation), and is listed in the report with its detail. */
  check(name: string, ok: boolean, detail?: string, item?: string): boolean {
    const known = !ok && this.finding !== null && (this.findingChecks === null || this.findingChecks.test(name));
    this.record.checks.push({ name, ok, detail, item, ...(known ? { known: true } : {}) });
    if (!known) expect.soft(ok, `${item ? `${item}: ` : ''}${name}${detail ? ` (${detail})` : ''}`).toBe(true);
    return ok;
  }

  metric(name: string, value: number | string): void {
    this.record.metrics[name] = typeof value === 'number' ? Math.round(value * 1000) / 1000 : value;
  }

  table(table: Table): void {
    this.record.tables.push(table);
  }

  /** Marks the proof as skipped (nothing in the library to run it on) and says why; the caller returns. */
  skip(reason: string): void {
    this.skipReason = reason;
    this.record.notes.push(reason);
  }

  note(text: string): void {
    this.record.notes.push(text);
  }

  sheet(file: string): void {
    this.record.sheets.push(path.relative(runDir(), file).split(path.sep).join('/'));
  }

  counts(inputs: number, outputs: number, bytesIn: number, bytesOut: number): void {
    Object.assign(this.record, { inputs, outputs, bytesIn, bytesOut });
  }

  /** Writes the record. `status` defaults to failed when any check failed (known when only known ones did), else passed. */
  finish(status?: Status): ScenarioRecord {
    if (this.done) return this.record;
    this.done = true;
    this.record.durationMs = Date.now() - this.started;
    const failed = this.record.checks.filter((c) => !c.ok);
    if (this.finding && status === undefined && failed.length === 0) {
      const detail = `${this.finding} no longer reproduces: remove the Recorder.known call and close the finding`;
      this.record.checks.push({ name: `the open finding ${this.finding} still reproduces`, ok: false, detail });
      expect.soft(false, detail).toBe(true);
      failed.push(this.record.checks.at(-1)!);
    }
    this.record.status = status ?? (failed.length === 0 ? 'passed' : failed.every((c) => c.known) ? 'known' : 'failed');
    fs.appendFileSync(path.join(runDir(), 'records.jsonl'), `${JSON.stringify(this.record)}\n`);
    return this.record;
  }
}

export function readRecords(dir: string): ScenarioRecord[] {
  const file = path.join(dir, 'records.jsonl');
  if (!fs.existsSync(file)) return [];
  // A scenario that ran twice (a worker restart) keeps its last record.
  const byId = new Map<string, ScenarioRecord>();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    // A run stopped in the middle of a write leaves a torn last line: the report is built from the lines that are whole.
    let record: ScenarioRecord;
    try {
      record = JSON.parse(line) as ScenarioRecord;
    } catch {
      continue;
    }
    byId.set(record.id, record);
  }
  return [...byId.values()];
}
