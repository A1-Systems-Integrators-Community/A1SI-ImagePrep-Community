// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A worker entry for the queue's tests: the op in the payload picks the behaviour (hog, dies, sleeps and the like), run as a real child of the `pipeline` profile.
import { readFileSync, writeFileSync } from 'node:fs';
import { serveWorker } from '@imageprep/procs';

interface Payload {
  op: string;
  [key: string]: unknown;
}

serveWorker(async (raw, ctx) => {
  const payload = raw as Payload;
  switch (payload.op) {
    case 'echo':
      return payload.value;
    case 'die':
      // a crash in native code, from the host's side: the process is gone with no answer
      process.kill(process.pid, 'SIGKILL');
      return null;
    case 'sleep':
      ctx.progress(0); // the worker is up
      await new Promise((resolve) => setTimeout(resolve, Number(payload.ms)));
      return 'slept';
    case 'hog': {
      // hold and touch memory, then wait: the watchdog ends the process over its cap
      const held = Buffer.alloc(Number(payload.megabytes) * 1024 * 1024, 1);
      await new Promise((resolve) => setTimeout(resolve, 30_000));
      return held.length;
    }
    case 'copy': {
      // read the staged input by its name in the working folder and write an output beside it
      const input = readFileSync(String(payload.input));
      writeFileSync(
        String(payload.output),
        Buffer.from(input.toString('latin1').toUpperCase(), 'latin1'),
      );
      return { size: input.length, cwd: process.cwd() };
    }
    case 'cancellable':
      return await new Promise((resolve) => {
        ctx.signal.addEventListener('abort', () => resolve('stopped'));
      });
    default:
      throw new Error('unknown op');
  }
});
