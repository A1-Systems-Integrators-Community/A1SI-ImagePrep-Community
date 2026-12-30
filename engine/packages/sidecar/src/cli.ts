// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** The process wiring: console to stderr, the real stdio, signals and exit. `main.ts` calls it with `process`. A start
 *  the database stopped ends with that exit code (`run` sees only a failed start); `--restore` is `restore-mode.ts`. */
import { writeSync } from 'node:fs';
import type { AppFactory } from './app.js';
import { redirectConsole } from './console.js';
import { EXIT, type ExitCode } from './exit.js';
import { restoreMode } from './restore-mode.js';
import { run, type Launcher } from './run.js';
import { startExitCode } from './start-check.js';

export interface ProcessLike {
  argv: string[];
  env: NodeJS.ProcessEnv;
  stdin: NodeJS.ReadableStream & import('node:stream').Readable;
  on(event: string, listener: (...args: never[]) => void): unknown;
  exit(code: number): never | void;
}

export interface Stdio {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export const fdStdio: Stdio = {
  stdout: (text) => void writeSync(1, text),
  stderr: (text) => void writeSync(2, text),
};

export async function main(
  proc: ProcessLike,
  createApp: AppFactory,
  io: Stdio = fdStdio,
  target: Pick<Console, 'log' | 'info' | 'debug' | 'warn' | 'error'> = console,
  launcher?: Launcher,
): Promise<void> {
  redirectConsole(target, io.stderr);
  proc.on('uncaughtException', (error: Error) => {
    io.stderr(`sidecar: uncaught: ${error.message}\n`);
    proc.exit(EXIT.died);
  });
  const argv = proc.argv.slice(2);
  const log = (line: string) => io.stderr(`${line}\n`);
  if (argv.includes('--restore')) {
    proc.exit(await restoreMode(argv, { stdin: proc.stdin, log }));
    return;
  }
  let refused: ExitCode | null = null;
  const code = await run(argv, {
    stdin: proc.stdin,
    writeStdout: io.stdout,
    log,
    env: proc.env,
    signals: proc as unknown as import('node:events').EventEmitter,
    launcher,
    endNow: () => process.kill(process.pid, 'SIGKILL'),
    createApp: async (config) => {
      try {
        return await createApp(config);
      } catch (error) {
        refused = startExitCode(error);
        throw error;
      }
    },
  });
  proc.exit(code === EXIT.died && refused !== null ? refused : code);
}
