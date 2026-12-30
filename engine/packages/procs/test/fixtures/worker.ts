// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A worker entry for the tests: the op in the payload picks the behavior.
import {
  chmodSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { Worker } from 'node:worker_threads';
import { serveWorker } from '../../src/index.js';

interface Payload {
  op: string;
  [key: string]: unknown;
}

/** Tries something a confined worker may not do; answers `allowed` or the error code. */
async function attempt(what: string, payload: Payload): Promise<string> {
  const target = String(payload.target ?? '');
  try {
    switch (what) {
      case 'read':
        readFileSync(target);
        break;
      case 'list':
        readdirSync(target);
        break;
      case 'write':
        writeFileSync(target, 'x');
        break;
      case 'symlink':
        symlinkSync(String(payload.to), target);
        break;
      case 'hardlink':
        linkSync(String(payload.to), target);
        break;
      case 'spawn':
        spawnSync(process.execPath, ['-e', '0']);
        break;
      case 'spawn-in-thread':
        await new Promise<void>((resolve, reject) => {
          const thread = new Worker(
            "const cp = require('node:child_process'); try { cp.spawnSync('x'); } catch (e) { throw e }",
            { eval: true },
          );
          thread.on('error', reject);
          thread.on('exit', () => resolve());
        });
        break;
      case 'read-in-thread':
        await new Promise<void>((resolve, reject) => {
          const thread = new Worker(`require('node:fs').readFileSync(${JSON.stringify(target)})`, {
            eval: true,
          });
          thread.on('error', reject);
          thread.on('exit', () => resolve());
        });
        break;
      // Node starts such a thread with none of the process's limits: the way round them
      case 'write-in-free-thread':
        await new Promise<void>((resolve, reject) => {
          const thread = new Worker(
            `require('node:fs').writeFileSync(${JSON.stringify(target)}, 'x')`,
            { eval: true, execArgv: [] },
          );
          thread.on('error', reject);
          thread.on('exit', () => resolve());
        });
        break;
      case 'sqlite': {
        const { DatabaseSync } = await import('node:sqlite');
        const db = new DatabaseSync(target);
        db.exec('CREATE TABLE t (a)');
        db.close();
        break;
      }
      case 'addon':
        process.dlopen({ exports: {} } as never, target);
        break;
      case 'wasi':
        new (await import('node:wasi')).WASI({ version: 'preview1' });
        break;
      case 'inspector':
        (await import('node:inspector')).open(0);
        break;
      case 'listen':
        await new Promise<void>((resolve, reject) => {
          const server = createServer().listen(0, '127.0.0.1', () => server.close(() => resolve()));
          server.on('error', reject);
        });
        break;
      case 'wasm':
        new (
          globalThis as unknown as { WebAssembly: { Module: new (bytes: Uint8Array) => unknown } }
        ).WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
        break;
      default:
        throw new Error('unknown attempt');
    }
    return 'allowed';
  } catch (error) {
    const code = (error as { code?: string }).code;
    return code ?? (error as Error).message;
  }
}

/** Writes all of `text` to a non-blocking fd (the channel's), spinning on EAGAIN as a blocked writer would wait. */
function writeAll(fd: number, text: string): void {
  const data = Buffer.from(text);
  let done = 0;
  while (done < data.length) {
    try {
      done += writeSync(fd, data, done);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') throw error;
    }
  }
}

serveWorker(async (raw, ctx) => {
  const payload = raw as Payload;
  switch (payload.op) {
    case 'echo':
      return payload.value;
    case 'progress':
      ctx.progress(1);
      ctx.progress(2);
      console.log('goes to stderr');
      return 'done';
    case 'fail':
      throw new Error('nope');
    case 'info':
      return {
        cwd: process.cwd(),
        env: Object.keys(process.env).sort(),
        vips: process.env.VIPS_BLOCK_UNTRUSTED,
        ortTelemetryOff: process.env.ORT_DISABLE_TELEMETRY,
        fontconfig: process.env.FONTCONFIG_FILE,
        pango: process.env.PANGOCAIRO_BACKEND,
        fontconfigText: process.env.FONTCONFIG_FILE
          ? readFileSync(process.env.FONTCONFIG_FILE, 'utf8')
          : undefined,
        pid: process.pid,
        ppid: process.ppid,
      };
    case 'attempt':
      return attempt(String(payload.what), payload);
    case 'spin':
      await ctx.progress(0); // running: a test cancels on this, not after a guessed time
      for (;;); // a synchronous hang: only the watchdog thread can end this
    case 'alloc': {
      const keep: Buffer[] = [];
      for (;;) keep.push(Buffer.alloc(32 << 20, 1));
    }
    case 'spam':
      for (let i = 0; i < 100_000; i += 1) ctx.progress(i);
      return 'sent';
    case 'forge':
      // a worker pretending the watchdog ended it, with and without a guessed nonce
      process.stderr.write(
        'procs-watchdog: memory\nprocs-watchdog: 00 budget\nprocs-watchdog:memory\n',
      );
      process.exit(3);
      return null;
    case 'exit':
      process.exit(3);
      return null;
    case 'flood':
      // a line over 1 MiB on the protocol channel (fd 3)
      writeAll(3, `${'x'.repeat(2 << 20)}\n`);
      return new Promise(() => {});
    case 'forge-stdout':
      // what a native library does: protocol-looking text on fd 1. It is not the protocol.
      process.stdout.write('{"type":"result","id":1,"value":"FORGED"}\n');
      return 'real';
    case 'forge-fd3':
      // the same on the channel: the host cannot tell it from the worker's own line, so it must be the right shape
      writeAll(3, '{"type":"result","id":99,"value":"FORGED"}\n');
      return new Promise(() => {});
    case 'locked': {
      // a folder the worker made and locked (its write grant allows it): removing the work folder must still work
      mkdirSync('locked');
      writeFileSync('locked/f', 'x');
      chmodSync('locked', 0);
      return 'locked';
    }
    case 'late-result':
      // a result written just before the process leaves: it must not be lost
      writeAll(3, '{"type":"result","id":1,"value":"late"}\n');
      process.exit(0);
      return null;
    case 'stderr-flood': {
      const line = `${'e'.repeat(1023)}\n`;
      for (let i = 0; i < 600; i += 1) process.stderr.write(line);
      for (;;); // then the budget ends it, and the verdict line comes after the flood
    }
    case 'big-result':
      return 'y'.repeat(2 << 20);
    case 'spam-progress':
      for (let i = 0; i < 100; i += 1) ctx.progress('p'.repeat(5000));
      return 'sent';
    case 'ready-again':
      // says `ready` for ever: the host's deadline, armed at the first, must still fire
      setInterval(() => writeAll(3, '{"type":"ready"}\n'), 200);
      return new Promise(() => {});
    case 'ready-never':
      process.exit(3);
      return null;
    case 'canceled':
      return new Promise((resolve) => {
        ctx.signal.addEventListener('abort', () => resolve('aborted'));
        ctx.progress(0); // running, with the listener in place
      });
    default:
      return new Promise(() => {}); // hang (async)
  }
});
