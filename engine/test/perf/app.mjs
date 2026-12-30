// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Cold start and idle memory of the packaged app. macOS only.
//
//   make desktop-package
//   .dev/node/bin/node engine/test/perf/app.mjs "desktop/release/mac-arm64/A1SI ImagePrep.app" [--runs 3]
//
// Each run starts the app with a throwaway `--user-data-dir` and times spawn to both `[shell] sidecar ready` and
// `[shell] ui loaded`. It uses the login keychain, as the app does (a package refuses Chromium's mock one): the first
// run adds its item there, and macOS may ask to allow a newer build. After `--idle` seconds it sums each process's
// physical footprint (`footprint`). "Cold" here is a fresh profile, not a cold file cache:
// only a reboot empties that. Exit status 1 over 15 s or 900 MiB.

import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const app = path.resolve(args[0]);
const macos = path.join(app, 'Contents', 'MacOS');
const executable = path.join(macos, readdirSync(macos)[0]);

function tree(root) {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,comm='], { encoding: 'utf8' })
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map(([, pid, ppid, command]) => ({ pid: Number(pid), ppid: Number(ppid), command }));
  const mine = new Set([root]);
  for (let grew = true; grew;) {
    grew = false;
    for (const row of rows)
      if (mine.has(row.ppid) && !mine.has(row.pid)) {
        mine.add(row.pid);
        grew = true;
      }
  }
  return rows.filter((row) => mine.has(row.pid));
}

function footprintMiB(pid) {
  try {
    const out = execFileSync('/usr/bin/footprint', ['-f', 'bytes', '-p', String(pid)], {
      encoding: 'utf8',
    });
    return Number(/phys_footprint:\s*(\d+)/.exec(out)?.[1] ?? 0) / 2 ** 20;
  } catch {
    return 0;
  }
}

async function run() {
  const userData = mkdtempSync(path.join(os.tmpdir(), 'imageprep-app-'));
  const started = performance.now();
  const child = spawn(executable, [`--user-data-dir=${userData}`], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exited = new Promise((resolve) => child.on('exit', resolve));
  let log = '';
  let ready = 0;
  let ui = 0;
  const onData = (chunk) => {
    log += chunk;
    const at = Number(((performance.now() - started) / 1000).toFixed(2));
    if (!ready && log.includes('[shell] sidecar ready')) ready = at;
    if (!ui && log.includes('[shell] ui loaded:')) ui = at;
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  try {
    while (!(ready && ui)) {
      if (child.exitCode !== null || performance.now() - started > 60_000)
        throw new Error(`the app did not come up:\n${log.slice(-1500)}`);
      await new Promise((r) => setTimeout(r, 50));
    }
    await new Promise((r) => setTimeout(r, Number(opt('idle', '15')) * 1000));
    const processes = tree(child.pid).map((row) => ({
      name: path.basename(row.command),
      mib: Math.round(footprintMiB(row.pid)),
    }));
    return {
      readySeconds: ready,
      uiSeconds: ui,
      totalMiB: processes.reduce((sum, p) => sum + p.mib, 0),
      processes,
    };
  } finally {
    child.kill('SIGTERM');
    await Promise.race([exited, new Promise((r) => setTimeout(r, 25_000))]);
    if (child.exitCode === null) child.kill('SIGKILL');
    rmSync(userData, { recursive: true, force: true });
  }
}

let failed = false;
for (let i = 0; i < Number(opt('runs', '3')); i++) {
  const result = await run();
  failed ||= Math.max(result.readySeconds, result.uiSeconds) > 15 || result.totalMiB > 900;
  console.log(JSON.stringify(result));
}
console.log(failed ? 'FAIL' : 'OK');
process.exit(failed ? 1 : 0);
