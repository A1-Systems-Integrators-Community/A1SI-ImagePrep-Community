// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** The real entries as real processes: the esbuild bundles of main.ts and dev/main.ts, a pipe, a socket. */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApiClient, developmentMainToken } from '@imageprep/testkit';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ask, cleanup, handshakeLine, LAUNCH, tempDir } from './helpers.js';
import { limit } from '../../../test/machine.mjs';

const COMMIT = 'c'.repeat(40);
let bundle = '';
let development = '';
let bundleDir = '';
const engineRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const children: ChildProcessWithoutNullStreams[] = [];

beforeAll(async () => {
  // inside node_modules, so the externals (sharp: `pixels` loads it) resolve as they do beside the packaged `dist/`
  bundleDir = path.join(
    engineRoot,
    'node_modules',
    '.cache',
    `imageprep-sidecar-test-${process.pid}`,
  );
  bundle = path.join(bundleDir, 'sidecar.mjs');
  development = path.join(bundleDir, 'sidecar-dev.mjs');
  const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '../src');
  await build({
    entryPoints: {
      sidecar: path.join(src, 'main.ts'),
      'sidecar-dev': path.join(src, 'dev/main.ts'),
    },
    outdir: bundleDir,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    define: { __BUILD_COMMIT__: JSON.stringify(COMMIT) }, // as tools/build.mjs does
    external: ['sharp', 'onnxruntime-node', 'better-sqlite3'],
    // The same banner as tools/build.mjs: bundled CommonJS dependencies (Fastify) still need require.
    banner: {
      js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
    logLevel: 'silent',
  });
});

afterAll(() => {
  for (const child of children) child.kill('SIGKILL');
  rmSync(bundleDir, { recursive: true, force: true });
  cleanup();
});

function start(args: string[], env: Record<string, string> = {}, entry = bundle) {
  const child = spawn(process.execPath, [entry, ...args], { env, stdio: 'pipe' });
  children.push(child);
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
  child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.on('exit', (code, signal) => resolve({ code, signal })),
  );
  const ready = async () => {
    const end = Date.now() + limit(10_000);
    while (!/READY .*\n/.test(stdout)) {
      if (Date.now() > end) throw new Error(`no READY; stderr: ${stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return (JSON.parse(/READY (.*)\n/.exec(stdout)![1]!) as { socket: string }).socket;
  };
  return { child, exited, ready, out: () => stdout, err: () => stderr };
}

describe('the sidecar process', () => {
  it('prints its steps and one READY line on stdout, serves, and stops on stdin EOF', async () => {
    const s = start(['--data-dir', tempDir()]);
    s.child.stdin.write(handshakeLine());
    const socket = await s.ready();
    const res = await ask(socket, '/health/');
    expect(res.status).toBe(200);
    expect(JSON.parse(res.text)).toEqual({ status: 'ok', git_sha: COMMIT });
    const steps = ['opening', 'checking', 'opening'].map((step) => JSON.stringify({ step }));
    expect(s.out()).toBe(
      `${steps.map((step) => `STARTING ${step}\n`).join('')}READY ${JSON.stringify({ socket })}\n`,
    );
    s.child.stdin.end();
    expect(await s.exited).toEqual({ code: 0, signal: null });
    expect(s.err()).not.toContain(LAUNCH);
  });

  it('keeps who is signed in when it takes the place of one that ended, and only then', async () => {
    const dir = tempDir();
    let session: string | null = null;
    const me = async (over: Record<string, unknown>) => {
      const s = start(['--data-dir', dir]);
      s.child.stdin.write(handshakeLine(over));
      const client = new ApiClient({
        baseUrl: 'http://localhost',
        socketPath: await s.ready(),
        launchToken: LAUNCH,
      });
      if (session === null) session = await client.signIn();
      client.session = session;
      const { status } = await client.request({ path: '/api/v1/user/me/', auth: 'session' });
      s.child.kill('SIGKILL');
      await s.exited;
      return status;
    };
    expect(await me({})).toBe(200);
    expect(await me({ resumed: true })).toBe(200);
    expect(await me({})).toBe(401);
    expect(await me({ resumed: true })).toBe(401);
  });

  it.skipIf(process.platform === 'win32')('stops on SIGTERM', async () => {
    const s = start(['--data-dir', tempDir()]);
    s.child.stdin.write(handshakeLine());
    await s.ready();
    s.child.kill('SIGTERM');
    expect((await s.exited).code).toBe(0);
  });

  it('exits 2 on a bad handshake', async () => {
    const bad = start(['--data-dir', tempDir()]);
    bad.child.stdin.write('{}\n');
    expect((await bad.exited).code).toBe(2);
    expect(bad.out()).toBe('');
  });
});

describe('the development engine', () => {
  const tokenFile = () => {
    const file = path.join(tempDir(), 'token');
    writeFileSync(file, LAUNCH, { mode: 0o600 });
    return file;
  };
  const freePort = () =>
    new Promise<number>((resolve) => {
      const server = createServer().listen(0, '127.0.0.1', () => {
        const { port } = server.address() as AddressInfo;
        server.close(() => resolve(port));
      });
    });

  it('has the launcher, for a development process only', async () => {
    const port = await freePort();
    const args = ['--data-dir', tempDir(), '--dev-test-port', String(port)];
    // no environment variable turns the launcher on; only the process's own development environment allows it
    expect((await start(args, {}, development).exited).code).toBe(64);
    const env = { IMAGEPREP_ENV: 'development', IMAGEPREP_LAUNCH_TOKEN_FILE: tokenFile() };
    const s = start(args, env, development);
    await s.ready();
    const client = new ApiClient({
      baseUrl: `http://127.0.0.1:${port}`,
      launchToken: LAUNCH,
      mainToken: developmentMainToken(LAUNCH),
    });
    client.session = await client.signIn();
    const me = await client.request({ path: '/api/v1/user/me/', auth: 'session' });
    expect(me.status).toBe(200);
    const reset = await client.request({ method: 'POST', path: '/dev-test/reset-local-account/' });
    expect(reset.json()).toEqual({ removed: true });
    s.child.kill('SIGTERM');
    await s.exited;
  });

  it('is no part of the engine that ships: no launcher, whatever the environment says, and none of its text', async () => {
    const args = ['--data-dir', tempDir(), '--dev-test-port', String(await freePort())];
    const env = { IMAGEPREP_ENV: 'development', IMAGEPREP_LAUNCH_TOKEN_FILE: tokenFile() };
    expect((await start(args, env).exited).code).toBe(64);
    const holds = (file: string) =>
      ['--dev-test-port', '/dev-test/', 'imageprep development main token'].map((text) =>
        readFileSync(file, 'utf8').includes(text),
      );
    expect(holds(bundle)).toEqual([false, false, false]);
    expect(holds(development)).toEqual([true, true, true]);
  });
});
