// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The native stack the E2E suite runs against (Playwright's `webServer`, e2e/playwright.config.ts).
 *
 *  1. a fresh data folder inside this run's own temporary folder (`E2E_RUN_DIR`, made by playwright.config.ts);
 *  2. the development engine (the pinned Node and `dist/sidecar-dev.mjs`, which `make test-e2e` builds): the shipped
 *     one's code with the test launcher (`--dev-test-port`, `IMAGEPREP_ENV=development`) and the launch token from
 *     `.dev/launch-token`. The app's own engine has no launcher;
 *  3. the Vite dev server on 127.0.0.1:3004 (opened as localhost:3004), proxying /api/ to it.
 *
 * It stops both when it receives SIGTERM or SIGINT. One run at a time: the ports are fixed.
 */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { engineCommand, TOKEN_FILE } from '../engine/stack.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUN_DIR = process.env.E2E_RUN_DIR;
if (!RUN_DIR || !path.isAbsolute(RUN_DIR)) {
  console.error('[e2e-stack] E2E_RUN_DIR is not set: start the stack through Playwright (playwright.config.ts)');
  process.exit(1);
}
const E2E_DATA_DIR = path.join(RUN_DIR, 'data');
const NODE = path.join(ROOT, '.dev', 'node', process.platform === 'win32' ? 'node.exe' : path.join('bin', 'node'));
const SIDECAR = path.join(ROOT, 'engine', 'dist', 'sidecar-dev.mjs');
const LOG = path.join(RUN_DIR, 'stack.log');

function die(message) {
  console.error(`[e2e-stack] ${message} (log: ${LOG})`);
  process.exit(1);
}

if (!fs.existsSync(NODE)) die('no pinned Node: run `make setup`');
if (!fs.existsSync(SIDECAR)) die('no engine bundle: run `make engine-dev`');
if (!fs.existsSync(TOKEN_FILE)) die('no .dev/launch-token: run `make desktop-token`');

fs.mkdirSync(E2E_DATA_DIR, { recursive: true, mode: 0o700 });

// The services' output goes to a log (a spec's failure is read from the report); `die` points at it.
const logFd = fs.openSync(LOG, 'w');
const children = [];
function run(name, command, args, env, cwd = ROOT) {
  const child = spawn(command, args, { cwd, env, stdio: ['ignore', logFd, logFd] });
  child.on('exit', (code, signal) => {
    if (!stopping) die(`${name} ended (${signal ?? code})`);
  });
  children.push(child);
}

let stopping = false;
function stop() {
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

// The pinned Node and a short environment: nothing else of the user's shell reaches the engine, which reads two variables.
const inherited = ['HOME', 'PATH', 'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT'].filter((n) => process.env[n]);
const spec = engineCommand('ts', E2E_DATA_DIR, Object.fromEntries(inherited.map((n) => [n, process.env[n]])));
run('sidecar', NODE, spec.args, spec.env);

const token = fs.readFileSync(TOKEN_FILE, 'utf8').trim();
const deadline = Date.now() + 180_000;
for (;;) {
  try {
    const res = await fetch(`http://127.0.0.1:${spec.port}/health/`, {
      headers: { 'X-ImagePrep-Launch-Token': token },
      signal: AbortSignal.timeout(2000),
    });
    if (res.ok) break;
  } catch {
    // not up yet
  }
  if (Date.now() > deadline) die('the engine did not answer within 180 s');
  await new Promise((r) => setTimeout(r, 500));
}

// Vite's own entry on this Node, not `npm run dev`: npm is a .cmd file on Windows, which spawn cannot start without a
// shell, and a shell would leave Vite running when the stack stops.
run(
  'frontend',
  process.execPath,
  [
    path.join(ROOT, 'frontend', 'node_modules', 'vite', 'bin', 'vite.js'),
    '--host',
    '127.0.0.1',
    '--port',
    '3004',
    '--strictPort',
  ],
  { ...process.env, VITE_API_PROXY_TARGET: `http://127.0.0.1:${spec.port}` },
  path.join(ROOT, 'frontend'),
);
console.log('[e2e-stack] started');
