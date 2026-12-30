// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The composition's backups (the start and daily backups had no caller): a start with a database
// backs it up before it is opened, the hourly check takes the daily one when the newest is 23 hours old, a failure is
// logged by class only and never stops the start, and close stops the check.
import { existsSync, mkdirSync, readdirSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { awake } from '@imageprep/procs';
import { BACKUP_CHECK_MS, composeApp, workerTempRoot, type AppConfig } from '../src/index.js';
import { LAUNCH, MAIN, SECRETS, cleanup, tempDir } from './helpers.js';

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

function config(dataDir: string, logs: string[]): AppConfig {
  return {
    launchToken: LAUNCH,
    mainToken: MAIN,
    allowedOrigin: 'app://imageprep',
    host: '127.0.0.1:5000',
    dataDir,
    installDir: path.join(dataDir, 'shared'),
    secrets: SECRETS,
    env: 'desktop',
    log: (line) => logs.push(line),
  };
}

const backups = (dataDir: string) =>
  readdirSync(path.join(dataDir, 'backups')).filter((n) => n.startsWith('imageprep-'));

describe('composeApp backups', () => {
  it('backs up at start once a database exists, then daily', async () => {
    const dataDir = tempDir();
    const logs: string[] = [];
    // first start: no database yet, so no backup
    await (await composeApp(config(dataDir, logs))).close();
    expect(() => backups(dataDir)).toThrow();

    // the process's clock keeps one timer for good, from when it is first asked: not one of the app's
    awake.now();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const app = await composeApp(config(dataDir, logs));
    try {
      const [first] = backups(dataDir);
      expect(first).toBeDefined();
      // make it a day old, under an older name, so the daily check is due and cannot collide with it
      const folder = path.join(dataDir, 'backups');
      const older = path.join(folder, 'imageprep-20200101-000000.sqlite3');
      renameSync(path.join(folder, first!), older);
      const dayAgo = new Date(Date.now() - 24 * 3600 * 1000);
      utimesSync(older, dayAgo, dayAgo);

      vi.advanceTimersByTime(BACKUP_CHECK_MS);
      await vi.waitFor(() => expect(backups(dataDir)).toHaveLength(2));
    } finally {
      await app.close();
    }
    expect(vi.getTimerCount()).toBe(0);
    expect(logs.filter((l) => l.includes('backup failed'))).toEqual([]);
  });

  it('a start backup that fails is logged by class and the app still starts', async () => {
    const dataDir = tempDir();
    const logs: string[] = [];
    await (await composeApp(config(dataDir, logs))).close();
    writeFileSync(path.join(dataDir, 'backups'), 'a file where the folder goes');
    const app = await composeApp(config(dataDir, logs));
    await app.close();
    expect(logs).toContainEqual(expect.stringMatching(/^Start backup failed: \w+$/));
  });
});

// Without the sweep at start, a crashed run's worker folders stay for good.
describe('composeApp worker folders', () => {
  it("removes the folders of a dead host's workers at start and leaves everything else", async () => {
    const dataDir = tempDir();
    const root = workerTempRoot(dataDir);
    expect(root).toBe(path.join(dataDir, 'tmp'));
    // a pid no system hands out, our own (a live host), and the upload spool's file
    const dead = path.join(root, 'imageprep-worker-99999999-abc123');
    const live = path.join(root, `imageprep-worker-${process.pid}-def456`);
    mkdirSync(path.join(dead, 'fontconfig'), { recursive: true });
    writeFileSync(path.join(dead, 'input.bin'), 'left over');
    mkdirSync(live);
    writeFileSync(path.join(root, 'upload-1'), 'spool');
    const logs: string[] = [];
    await (await composeApp(config(dataDir, logs))).close();
    expect(existsSync(dead)).toBe(false);
    expect(existsSync(live)).toBe(true);
    expect(existsSync(path.join(root, 'upload-1'))).toBe(true);
    expect(logs).toContain('Removed 1 worker folders left by an earlier run.');
  });

  it('starts when there is no temp folder yet, and logs nothing about it', async () => {
    const dataDir = tempDir();
    const logs: string[] = [];
    await (await composeApp(config(dataDir, logs))).close();
    expect(logs.filter((l) => l.includes('worker folders'))).toEqual([]);
  });
});
