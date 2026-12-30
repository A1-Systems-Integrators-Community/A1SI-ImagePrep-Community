// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Look at a proof run in the app: `make proofs-browse [RUN=<id>] [FRESH=1]`.
 *
 * It copies the run's data folder to .dev/proofs-browse/<id>/ (the engine writes to the folder it serves, and a run is
 * evidence), starts the E2E stack on the copy (e2e/stack/start.mjs: engine 8013, UI 3004) and opens a Chromium
 * window that sends the launch token as the shell does. Closing the window stops both. The copy is kept and reused;
 * FRESH=1 makes it again.
 */
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const RUNS = path.join(ROOT, 'e2e', 'proofs', 'runs');
const UI = 'http://localhost:3004';

const die = (message) => {
  console.error(`[browse] ${message}`);
  process.exit(1);
};

const database = (id) => path.join(RUNS, id, 'data', 'imageprep.sqlite3');
const runs = fs.existsSync(RUNS) ? fs.readdirSync(RUNS).filter((id) => fs.existsSync(database(id))) : [];
if (runs.length === 0) die('no run with data in e2e/proofs/runs: run `make test-proofs` first');

/** Without RUN, the newest full run: a run within a tenth of the largest (the last one is often one re-run scenario). */
const size = (run) => fs.statSync(database(run)).size;
const largest = Math.max(...runs.map(size));
const id = process.env.RUN || runs.filter((run) => size(run) >= 0.9 * largest).sort().at(-1);
if (!runs.includes(id)) die(`no data for run ${id}. Runs with data:\n  ${runs.join('\n  ')}`);

const free = (port) =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
for (const port of [3004, 8013]) {
  if (!(await free(port))) die(`port ${port} is in use (make desktop-dev, backend, frontend or an E2E run): stop it first`);
}

const dir = path.join(ROOT, '.dev', 'proofs-browse', id);
const data = path.join(dir, 'data');
const complete = path.join(dir, 'copied');
if (process.env.FRESH || !fs.existsSync(complete)) {
  console.log(`[browse] Copying the data of ${id} (a full run is several GB)...`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.cpSync(path.join(RUNS, id, 'data'), data, { recursive: true });
  fs.writeFileSync(complete, '');
}
// The engine serves only an owner-only data folder, and a copy takes the umask's mode.
fs.chmodSync(data, 0o700);

const token = fs.readFileSync(path.join(ROOT, '.dev', 'launch-token'), 'utf8').trim();
const stack = spawn(process.execPath, [path.join(ROOT, 'e2e', 'stack', 'start.mjs')], {
  cwd: ROOT,
  env: { ...process.env, E2E_RUN_DIR: dir },
  stdio: 'inherit',
});

let browser;
let stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  await browser?.close().catch(() => {});
  if (stack.exitCode === null) {
    const ended = new Promise((resolve) => stack.once('exit', resolve));
    stack.kill('SIGTERM');
    await ended;
  }
  process.exit(code);
}
stack.on('exit', (code) => void stop(code ?? 1));
process.on('SIGINT', () => void stop(0));
process.on('SIGTERM', () => void stop(0));

const deadline = Date.now() + 180_000;
for (;;) {
  try {
    // The UI's proxy to the engine: both are up when this answers.
    const res = await fetch(`${UI}/health/`, {
      headers: { 'X-ImagePrep-Launch-Token': token },
      signal: AbortSignal.timeout(2000),
    });
    if (res.ok) break;
  } catch {
    // not up yet
  }
  if (Date.now() > deadline) {
    console.error(`[browse] The stack did not answer (log: ${path.join(dir, 'stack.log')})`);
    await stop(1);
  }
  await new Promise((r) => setTimeout(r, 500));
}

// SHOT=<png> is the self-check: no window, one screenshot, stop.
const shot = process.env.SHOT;
browser = await chromium.launch({ headless: Boolean(shot), args: ['--window-size=1440,960'] });
const context = await browser.newContext({
  viewport: shot ? { width: 1440, height: 960 } : null,
  colorScheme: null,
  acceptDownloads: true,
});
// As e2e/helpers/launch.ts: only to this stack's /api/ and /health/, never to a navigation.
await context.route(
  (url) => url.origin === UI && (url.pathname.startsWith('/api/') || url.pathname.startsWith('/health/')),
  async (route) => {
    const request = route.request();
    if (request.isNavigationRequest()) return route.continue();
    await route.continue({ headers: { ...request.headers(), 'x-imageprep-launch-token': token } }).catch(() => {});
  },
);
browser.on('disconnected', () => void stop(0));
const page = await context.newPage();
page.on('close', () => void stop(0));
await page.goto(`${UI}${process.env.OPEN_PATH ?? '/'}`);
if (shot) {
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: shot });
  await stop(0);
}
console.log(`[browse] ${id} is open. Close the window (or Ctrl+C) to stop.`);
