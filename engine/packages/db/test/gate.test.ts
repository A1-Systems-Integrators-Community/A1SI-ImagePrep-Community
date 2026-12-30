// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { limit } from '../../../test/machine.mjs';

// The short form of the node:sqlite gate (the full 300 s run is `npm run db:gate`, and a CI job): two processes write
// and read one file for a few seconds, and nothing is "database is locked".
const run = (...args: string[]) =>
  spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../gate/run.mjs', import.meta.url)), ...args],
    {
      encoding: 'utf8',
      timeout: limit(60_000),
    },
  );

describe('the node:sqlite concurrency gate', () => {
  it('passes with two processes under BEGIN IMMEDIATE', () => {
    const result = run('--seconds', '3', '--workers', '2');
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.locked).toBe(0);
    expect(report.completed).toBeGreaterThan(0);
    expect(report.integrity).toBe('ok');
  });

  it('can fail: the deferred mode it is meant to catch is reported', () => {
    const result = run('--seconds', '4', '--workers', '3', '--mode', 'DEFERRED');
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout).locked).toBeGreaterThan(0);
  });
});
