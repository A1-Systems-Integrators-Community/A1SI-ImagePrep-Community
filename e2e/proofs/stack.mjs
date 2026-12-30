// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The engine the proofs run against (Playwright's `webServer`): the built sidecar on the pinned Node through its
 * development launcher (fixed port, the launch token from .dev/launch-token), on a data folder that belongs to
 * this run. No frontend and no browser: the proofs call the API like the app does. Stops on SIGTERM or SIGINT.
 */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RUN_DIR = process.env.PROOF_RUN_DIR;
const PORT = Number(process.env.PROOF_ENGINE_PORT ?? 8014);
const NODE = path.join(ROOT, '.dev', 'node', process.platform === 'win32' ? 'node.exe' : path.join('bin', 'node'));
const SIDECAR = path.join(ROOT, 'engine', 'dist', 'sidecar-dev.mjs');
const TOKEN_FILE = path.join(ROOT, '.dev', 'launch-token');

const die = (message) => {
  console.error(`[proof-stack] ${message}`);
  process.exit(1);
};
if (!RUN_DIR || !path.isAbsolute(RUN_DIR)) die('PROOF_RUN_DIR is not set: start the proofs through e2e/proofs/playwright.config.ts');
if (!fs.existsSync(NODE)) die('no pinned Node: run `make setup` (or `imageprep.cmd setup` on Windows)');
if (!fs.existsSync(SIDECAR)) die('no engine bundle: run `make engine-dev`');
if (!fs.existsSync(TOKEN_FILE)) die('no .dev/launch-token: run `make desktop-token`');

const dataDir = path.join(RUN_DIR, 'data');
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
const log = fs.openSync(path.join(RUN_DIR, 'engine.log'), 'a');

// A short environment: nothing else of the user's shell reaches the engine, which reads two variables.
const inherited = ['HOME', 'PATH', 'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT', 'USERPROFILE', 'LOCALAPPDATA'].filter((n) => process.env[n]);
const env = { ...Object.fromEntries(inherited.map((n) => [n, process.env[n]])), IMAGEPREP_ENV: 'development', IMAGEPREP_LAUNCH_TOKEN_FILE: TOKEN_FILE };
const child = spawn(NODE, [SIDECAR, '--data-dir', dataDir, '--dev-test-port', String(PORT)], { cwd: ROOT, env, stdio: ['ignore', log, log] });

let stopping = false;
const stop = () => {
  stopping = true;
  child.kill('SIGTERM');
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
child.on('exit', (code, signal) => {
  if (!stopping) die(`the engine ended (${signal ?? code}); see ${path.join(RUN_DIR, 'engine.log')}`);
  process.exit(0);
});
console.log(`[proof-stack] engine on 127.0.0.1:${PORT}, data in ${dataDir}`);
