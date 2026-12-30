// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The sidecar's life: arguments, handshake, bind, data folder (5), lock (4), secrets (3), app, `READY`, serve, stop.
 * On stdout a start says `STARTING {"step": ...}` before each part that may take long, then `READY {"socket": ...}` (a
 * launcher's: `{"port": n}`), and nothing else ever. Everything the process touches comes in through `RunDeps`, so a test runs it in-process.
 */
import http from 'node:http';
import path from 'node:path';
import type { EventEmitter } from 'node:events';
import type { Readable } from 'node:stream';
import { concealed } from '@imageprep/contract';
import { privateAddress, type Address } from './address.js';
import type { AppConfig, AppFactory, EngineApp, StartStep } from './app.js';
import { DataDirError, ensurePrivate } from './data-dir.js';
import { EXIT, type ExitCode } from './exit.js';
import {
  parseHandshake,
  parseSecrets,
  readHandshakeLine,
  SecretsError,
  type Handshake,
  type Secrets,
} from './handshake.js';
import { LOCK_FILE, LockBusyError, lockWithin } from './lock.js';

export const SHUTDOWN_MS = 20_000;
/** How long a start waits for another engine to leave the library: an app closed a moment ago may still be putting work back. */
export const LOCK_WAIT_MS = 30_000;
/** How often the socket is marked as in use (`Address.refresh`). */
const REFRESH_MS = 60 * 60 * 1000;
/** The `Host` of every request on the shell's socket, which has no address of its own. */
export const SOCKET_HOST = 'localhost';

export interface RunDeps {
  stdin: Readable;
  /** The only writer of stdout: the `STARTING` lines and `READY`. */
  writeStdout: (text: string) => void;
  log: (line: string) => void;
  env: NodeJS.ProcessEnv;
  /** `process`, or a stand-in that emits SIGTERM, SIGINT and SIGBREAK. */
  signals: EventEmitter;
  createApp: AppFactory;
  /** The development engine's only. */
  launcher?: Launcher;
  shutdownMs?: number;
  lockWaitMs?: number;
  refreshMs?: number;
  /** Ends the process when a stop takes longer than `shutdownMs` (the real one is `process.exit`). */
  forceExit?: (code: number) => void;
  /**
   * Ends the process at once after a start that was given up: a check of a large database is one call into SQLite, in a
   * thread that an ordinary exit waits for. It only reads, and what writes is safe to cut short at any point.
   */
  endNow?: () => void;
  handshakeTimeoutMs?: number;
}

export interface Args {
  dataDir: string;
  testPort: number | null;
}

/**
 * A start without the shell. The app that ships holds none: the one there is (`dev/launcher.ts`) is compiled into the
 * development engine alone (`dist/sidecar-dev.mjs`).
 */
export interface Launcher {
  /** The argument that asks for it, with the loopback port to listen on. */
  option: string;
  allowed: (env: NodeJS.ProcessEnv) => boolean;
  /** What the shell would have sent on stdin. */
  handshake: (env: NodeJS.ProcessEnv, dataDir: string) => Handshake;
}

/** `--data-dir <absolute>` and, with a launcher that allows it, its option and a port; null for a usage error. */
export function parseArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  launcher?: Launcher,
): Args | null {
  let dataDir: string | null = null;
  let testPort: number | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i];
    const value = argv[i + 1];
    if (value === undefined) return null;
    if (name === '--data-dir' && dataDir === null) dataDir = value;
    else if (launcher && name === launcher.option && testPort === null) testPort = Number(value);
    else return null;
    i += 1;
  }
  if (dataDir === null || !path.isAbsolute(dataDir)) return null;
  if (testPort !== null) {
    const valid = Number.isInteger(testPort) && testPort >= 1 && testPort <= 65535;
    if (!valid || !launcher!.allowed(env)) return null;
  }
  return { dataDir, testPort };
}

/** On the shell's private address, or for the test launcher on a loopback port (an IP literal: nothing is looked up). */
function listen(server: http.Server, where: { path: string } | { port: number }): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen('port' in where ? { ...where, host: '127.0.0.1' } : where, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

export async function run(argv: readonly string[], deps: RunDeps): Promise<ExitCode> {
  const fail = (code: ExitCode, message: string): ExitCode => {
    deps.log(`sidecar: ${message}`);
    return code;
  };
  const args = parseArgs(argv, deps.env, deps.launcher);
  if (!args) return fail(EXIT.usage, 'usage: sidecar --data-dir <absolute path>');
  const launcher = args.testPort ? deps.launcher : undefined;

  let handshake: Handshake;
  try {
    handshake = launcher
      ? launcher.handshake(deps.env, args.dataDir)
      : parseHandshake(await readHandshakeLine(deps.stdin, deps.handshakeTimeoutMs));
  } catch (error) {
    return fail(EXIT.handshake, `handshake refused: ${(error as Error).message}`);
  }

  let current: EngineApp | null = null;
  const server = http.createServer((req, res) => {
    if (current) return void current.listener(req, res);
    res.writeHead(503).end();
  });
  // Without a listener Node writes `100 Continue` itself, before the app (and its gate) sees the request.
  server.on('checkContinue', (req, res) => {
    if (current) return void (current.checkContinue ?? current.listener)(req, res);
    res.writeHead(503).end();
  });
  let release: (() => void) | null = null;
  let address: Address | null = null;
  let refresher: NodeJS.Timeout | undefined;
  let stopping = false;
  let givenUp = false;
  let code: ExitCode = EXIT.stopped;
  let stop: () => void = () => {};
  const stopped = new Promise<void>((resolve) => {
    stop = resolve;
  });
  const requestStop = (why: ExitCode = EXIT.stopped) => {
    if (stopping) return;
    stopping = true;
    code = why;
    stop();
  };

  // Stop sources are armed before anything slow starts, so a stop at any point of the start-up is seen.
  server.on('close', () => requestStop(EXIT.died));
  server.on('error', () => requestStop(EXIT.died));
  for (const name of ['SIGTERM', 'SIGINT', 'SIGBREAK']) {
    deps.signals.on(name, () => requestStop(EXIT.stopped));
  }
  if (!args.testPort) {
    // The shell's pipe: its end means the shell is gone. (The test launcher's stdin is not that pipe.)
    for (const event of ['end', 'close', 'error']) {
      deps.stdin.on(event, () => requestStop(EXIT.stopped));
    }
    // The end may have come in the same breath as the handshake line, before these listeners.
    if (deps.stdin.readableEnded || deps.stdin.destroyed) requestStop(EXIT.stopped);
  }

  try {
    const step = (name: StartStep) => {
      if (!stopping) deps.writeStdout(`STARTING ${JSON.stringify({ step: name })}\n`);
    };
    step('opening');
    let ready: { port: number } | { socket: string };
    try {
      if (args.testPort) {
        ready = { port: args.testPort };
        await listen(server, ready);
      } else {
        address = privateAddress(deps.env);
        ready = { socket: address.path };
        await listen(server, { path: address.path });
      }
    } catch (error) {
      return fail(EXIT.died, `cannot listen (${(error as NodeJS.ErrnoException).code})`);
    }
    try {
      ensurePrivate(args.dataDir);
    } catch (error) {
      if (error instanceof DataDirError) return fail(EXIT.dataDir, error.message);
      throw error;
    }
    try {
      release = await lockWithin(path.join(args.dataDir, LOCK_FILE), {
        ms: deps.lockWaitMs ?? LOCK_WAIT_MS,
        stopped: () => stopping,
        waiting: () => step('waiting'),
      });
    } catch (error) {
      if (stopping) return code;
      if (error instanceof LockBusyError) return fail(EXIT.inUse, error.message);
      throw error;
    }
    let secrets: Secrets;
    try {
      secrets = parseSecrets(handshake.secrets);
    } catch (error) {
      if (error instanceof SecretsError) return fail(EXIT.secrets, `secrets: ${error.message}`);
      throw error;
    }

    const config: AppConfig = {
      launchToken: handshake.launchToken,
      mainToken: handshake.mainToken,
      allowedOrigin: handshake.allowedOrigin,
      host: 'port' in ready ? `127.0.0.1:${ready.port}` : SOCKET_HOST,
      dataDir: args.dataDir,
      installDir: handshake.installDir,
      secrets: concealed(secrets),
      env: launcher ? 'development' : 'desktop',
      resumed: handshake.resumed,
      onStep: step,
      log: deps.log,
    };
    const starting = Promise.resolve(deps.createApp(config));
    // The shell gone while a large library is checked: nothing waits for the end of that
    current = await Promise.race([starting, stopped.then(() => null)]);
    if (current === null) {
      starting.then((app) => app.close()).catch(() => {});
      givenUp = true;
      return code;
    }

    // A stop that arrived while the app was starting (the shell died, a signal): no READY, a clean exit.
    if (stopping) return code;
    deps.writeStdout(`READY ${JSON.stringify(ready)}\n`);
    refresher = setInterval(() => {
      try {
        address?.refresh();
      } catch {
        deps.log('sidecar: the socket is gone');
        requestStop(EXIT.died); // the shell starts another
      }
    }, deps.refreshMs ?? REFRESH_MS).unref();
    await stopped;
  } catch (error) {
    // An unexpected failure: the message may name a path, never a token (none is ever put in one).
    return fail(EXIT.died, `failed: ${(error as Error).message}`);
  } finally {
    clearInterval(refresher);
    // A stop that hangs must not keep the shell waiting past its own kill.
    const watchdog = setTimeout(
      () => (deps.forceExit ?? process.exit)(EXIT.died),
      deps.shutdownMs ?? SHUTDOWN_MS,
    );
    watchdog.unref();
    server.closeAllConnections();
    await new Promise<void>((resolve) =>
      server.listening ? server.close(() => resolve()) : resolve(),
    );
    await current?.close().catch(() => {});
    release?.();
    address?.dispose();
    clearTimeout(watchdog);
    if (givenUp) deps.endNow?.();
  }
  return code;
}
