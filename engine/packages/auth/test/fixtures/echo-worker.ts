// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A stand-in for the Argon2 worker: answers `hash` and `verify` without hashing, and misbehaves on cue.
//   crash: the thread ends; throw: an uncaught error; fail: an error reply; hang: never answers;
//   slow: answers after 30 ms with the most calls it ever had running at once; tid: answers with its thread id.
import { parentPort, threadId } from 'node:worker_threads';

const port = parentPort!;
let running = 0;
let most = 0;
port.on('message', (m: { id: number; op: string; secret: string }) => {
  if (m.secret === 'crash') process.exit(3);
  if (m.secret === 'throw') {
    setImmediate(() => {
      throw new Error('boom');
    });
    return;
  }
  if (m.secret === 'hang') return;
  port.postMessage({ id: 9999, value: 'stray' }); // an answer nobody asked for
  if (m.secret === 'fail') {
    port.postMessage({ id: m.id, error: 'RangeError' });
  } else if (m.secret === 'slow') {
    most = Math.max(most, ++running);
    setTimeout(() => {
      running--;
      port.postMessage({ id: m.id, value: `$argon2id$echo$most=${most}` });
    }, 30);
  } else if (m.secret === 'tid') {
    port.postMessage({ id: m.id, value: `$argon2id$echo$thread=${threadId}` });
  } else {
    port.postMessage({ id: m.id, value: m.op === 'hash' ? `$argon2id$echo$${m.secret}` : true });
  }
});
