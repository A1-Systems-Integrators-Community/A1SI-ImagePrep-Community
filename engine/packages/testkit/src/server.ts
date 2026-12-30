// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Boot an engine for a test: in this process from a factory (the stub, or the real engine's), as a child process (the
// bundled sidecar, in the shell's handshake mode or the development test mode), or attach to one that already runs.
// Every boot gets a temp data folder and random tokens; a child started as the shell does listens on a socket.
import { spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { ApiClient } from './client.js';
import { startStub } from './stub.js';

/** As the shell starts the app, or the development engine through its test launcher. */
export type Start = 'desktop' | 'development';

export interface EngineStartOptions {
  dataDir: string;
  launchToken: string;
  mainToken: string;
  start: Start;
  /** A fixed port (the E2E stack's); a free one when omitted. */
  port?: number;
}

export interface EngineHandle {
  /** 0 for an engine on a socket. */
  port: number;
  /** The shell's socket or pipe, for an engine that listens on no port. */
  socketPath?: string;
  close(): Promise<void>;
}

/** Start an engine in this process on 127.0.0.1 and report its port. */
export type EngineFactory = (options: EngineStartOptions) => Promise<EngineHandle>;

export interface BootedServer {
  baseUrl: string;
  port: number;
  dataDir: string;
  launchToken: string;
  mainToken: string;
  start: Start;
  client(): ApiClient;
  /** The last of a child's stderr (absent for an engine in this process). */
  log?(): string;
  close(): Promise<void>;
}

const token = () => randomBytes(32).toString('base64url');

/** The development launcher's main token (`sidecar/src/run.ts`; this package can't import it). */
export const developmentMainToken = (launchToken: string): string =>
  createHmac('sha256', launchToken).update('imageprep development main token').digest('base64url');

function finish(
  handle: EngineHandle,
  options: EngineStartOptions,
  extraClose: () => void,
): BootedServer {
  const baseUrl = handle.socketPath ? 'http://localhost' : `http://127.0.0.1:${handle.port}`;
  return {
    baseUrl,
    port: handle.port,
    dataDir: options.dataDir,
    launchToken: options.launchToken,
    mainToken: options.mainToken,
    start: options.start,
    client: () =>
      new ApiClient({
        baseUrl,
        ...(handle.socketPath && { socketPath: handle.socketPath }),
        launchToken: options.launchToken,
        mainToken: options.mainToken,
      }),
    async close() {
      await handle.close();
      extraClose();
    },
  };
}

function tempData(dataDir?: string): { dir: string; cleanup: () => void } {
  if (dataDir) return { dir: dataDir, cleanup: () => undefined };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imageprep-engine-'));
  fs.chmodSync(dir, 0o700);
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

export interface BootOptions {
  /** The engine to start in this process; the stub when omitted. */
  factory?: EngineFactory;
  dataDir?: string;
  start?: Start;
  /** The launch token to use (the E2E stack's, from a file); random when omitted. */
  launchToken?: string;
  port?: number;
}

/** Start an engine in this process with a temp data folder. Call `close()` when done. */
export async function bootServer(boot: BootOptions = {}): Promise<BootedServer> {
  const data = tempData(boot.dataDir);
  const launchToken = boot.launchToken ?? token();
  const options: EngineStartOptions = {
    dataDir: data.dir,
    launchToken,
    mainToken: developmentMainToken(launchToken),
    start: boot.start ?? 'development',
    ...(boot.port ? { port: boot.port } : {}),
  };
  const handle = await (boot.factory ?? startStub)(options);
  return finish(handle, options, data.cleanup);
}

export interface ChildSpec {
  command: string;
  /** `{dataDir}` and `{port}` are replaced. */
  args: string[];
  env?: Record<string, string>;
  /** The origin the shell allows (the handshake's `allowed_origin`). */
  allowedOrigin?: string;
  /** Profile secrets for the handshake line (random ones when omitted; never the environment). */
  secrets?: Record<string, string>;
  /**
   * The development engine's test launcher (`sidecar-dev.mjs --dev-test-port`, `IMAGEPREP_ENV=development`): the launch token comes from a file
   * the kit writes, the port is a free one the kit picks and there is no handshake. Without it the child
   * is started as the shell does.
   */
  devTest?: boolean;
  start?: Start;
  dataDir?: string;
  readyTimeoutMs?: number;
  /** How long `close()` waits after ending stdin, and again after SIGTERM, before escalating (ms). */
  graceMs?: number;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

/**
 * Start the sidecar as a child. Shell mode: the handshake as one JSON line on stdin, then `READY {"socket": ...}` on stdout;
 * the child exits when stdin ends. Development test mode: see `ChildSpec.devTest`. `close()` ends it and escalates to
 * SIGTERM and SIGKILL.
 */
export async function bootChild(spec: ChildSpec): Promise<BootedServer> {
  if (spec.devTest && spec.start === 'desktop') {
    throw new Error('the development test launcher is no desktop start');
  }
  const data = tempData(spec.dataDir);
  const launchToken = token();
  const options: EngineStartOptions = {
    dataDir: data.dir,
    launchToken,
    // The launcher makes its own from the launch token (`sidecar/src/dev/launcher.ts`)
    mainToken: spec.devTest ? developmentMainToken(launchToken) : token(),
    start: spec.devTest ? 'development' : (spec.start ?? 'desktop'),
  };
  const env: Record<string, string> = { ...spec.env, IMAGEPREP_DATA_DIR: data.dir };
  let testPort: number | null = null;
  let tokenDir: string | null = null;
  if (spec.devTest) {
    testPort = await freePort();
    tokenDir = fs.mkdtempSync(path.join(os.tmpdir(), 'imageprep-token-'));
    const file = path.join(tokenDir, 'launch-token');
    fs.writeFileSync(file, options.launchToken, { mode: 0o600 });
    env.IMAGEPREP_ENV = 'development';
    env.IMAGEPREP_LAUNCH_TOKEN_FILE = file;
  }
  const args = spec.args.map((a) =>
    a.replace('{dataDir}', data.dir).replace('{port}', String(testPort ?? '')),
  );
  if (testPort !== null) args.push('--dev-test-port', String(testPort));
  const cleanup = () => {
    data.cleanup();
    if (tokenDir) fs.rmSync(tokenDir, { recursive: true, force: true });
  };
  const child = spawn(spec.command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (c: Buffer) => (stderr = (stderr + c.toString()).slice(-2000)));
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  child.stdin.on('error', () => undefined);
  if (!spec.devTest) {
    const secrets = spec.secrets ?? {
      SECRET_KEY: randomBytes(48).toString('base64url'),
    };
    const handshake = {
      launch_token: options.launchToken,
      main_token: options.mainToken,
      allowed_origin: spec.allowedOrigin ?? 'http://localhost:3004',
      install_dir: path.join(data.dir, 'shared'),
      secrets,
    };
    child.stdin.write(`${JSON.stringify(handshake)}\n`);
  }

  const ready = await new Promise<{ port?: number; socket?: string }>((resolve, reject) => {
    let out = '';
    const timer = setTimeout(
      () => reject(new Error(`no READY line within the time limit; stderr: ${stderr}`)),
      spec.readyTimeoutMs ?? 60_000,
    );
    child.stdout.on('data', (c: Buffer) => {
      out += c.toString();
      const m = /^READY (\{.*\})$/m.exec(out);
      if (m) {
        clearTimeout(timer);
        resolve(JSON.parse(m[1]!) as { port?: number; socket?: string });
      }
    });
    void exited.then((code) => {
      clearTimeout(timer);
      reject(new Error(`the sidecar exited with ${code} before READY; stderr: ${stderr}`));
    });
  }).catch((error: Error) => {
    child.kill('SIGKILL');
    cleanup();
    throw error;
  });

  const grace = () => new Promise((r) => setTimeout(() => r('late'), spec.graceMs ?? 5000));
  const close = async () => {
    // Shell mode: the child stops when stdin ends. The test launcher ignores stdin, so it is told to stop.
    if (spec.devTest) child.kill('SIGTERM');
    else child.stdin.end();
    if ((await Promise.race([exited, grace()])) === 'late') {
      child.kill('SIGTERM');
      if ((await Promise.race([exited, grace()])) === 'late') child.kill('SIGKILL');
      await exited;
    }
  };
  const handle = { port: ready.port ?? 0, socketPath: ready.socket, close };
  return { ...finish(handle, options, cleanup), log: () => stderr };
}

/** Attach to an engine that is already running, with its tokens. Nothing is started or stopped. */
export function connectServer(baseUrl: string, launchToken: string, mainToken = ''): ApiClient {
  return new ApiClient({ baseUrl, launchToken, mainToken: mainToken || undefined });
}
