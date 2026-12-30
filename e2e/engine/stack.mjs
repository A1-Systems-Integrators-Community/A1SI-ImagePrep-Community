// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * How the suite starts the engine: `ENGINE=ts` (the built sidecar, `make engine-build`) or `ENGINE=stub` (the
 * testkit's stub, for proving the runner). Both take the development launch token from `.dev/launch-token` and a fixed
 * port (8013).
 *
 * `engineCommand` is what `e2e/stack/start.mjs` (the whole suite) and the API check
 * (e2e/engine/playwright.config.ts) use: the one place that knows the engine's arguments and port.
 */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const TOKEN_FILE = path.join(ROOT, '.dev', 'launch-token');

export const PORTS = { ts: 8013, stub: 8013 };

/** `{ command, args, env, port }` to start `engine` on `dataDir` with the development launcher. */
export function engineCommand(engine, dataDir, env = process.env) {
  const port = PORTS[engine];
  if (!port) throw new Error(`ENGINE must be ts or stub, not ${engine}`);
  if (engine === 'ts') {
    return {
      port,
      command: process.execPath,
      args: [
        path.join(ROOT, 'engine', 'dist', 'sidecar-dev.mjs'),
        '--data-dir',
        dataDir,
        '--dev-test-port',
        String(port),
      ],
      env: { ...env, IMAGEPREP_ENV: 'development', IMAGEPREP_LAUNCH_TOKEN_FILE: TOKEN_FILE },
    };
  }
  return {
    port,
    command: process.execPath,
    args: [
      path.join(ROOT, 'engine', 'tools', 'conformance.mjs'),
      'serve',
      '--port',
      String(port),
      '--token-file',
      TOKEN_FILE,
    ],
    env: { ...env },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const engine = process.env.ENGINE ?? 'stub';
  if (!fs.existsSync(TOKEN_FILE)) {
    console.error('[engine-stack] no .dev/launch-token: run `make desktop-token`');
    process.exit(1);
  }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imageprep-engine-check-'));
  fs.chmodSync(dataDir, 0o700);
  const spec = engineCommand(engine, dataDir);
  const child = spawn(spec.command, spec.args, {
    cwd: ROOT,
    env: spec.env,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  let stopping = false;
  const stop = () => {
    stopping = true;
    child.kill('SIGTERM');
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  child.on('exit', (code, signal) => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    if (!stopping) {
      console.error(`[engine-stack] ${engine} ended (${signal ?? code})`);
      process.exit(1);
    }
    process.exit(0);
  });
  console.log(`[engine-stack] ${engine} on 127.0.0.1:${spec.port}`);
}
