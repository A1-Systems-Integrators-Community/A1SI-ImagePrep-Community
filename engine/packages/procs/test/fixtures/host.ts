// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A host for the parent-death test: starts a worker, prints its pid, then lives until it is killed.
import { spawnWorker } from '../../src/index.js';

const worker = spawnWorker({
  entry: process.argv[2] ?? '',
  budgetMs: 120_000,
  rssCapBytes: 4 * 2 ** 30,
});
await worker.ready;
// A request that never ends: the worker is busy (the hardest case for the pipe EOF) or `spin` blocks its main thread.
void worker.call({ op: process.argv[3] ?? 'hang' }).catch(() => {});
process.stdout.write(`CHILD ${worker.pid}\n`);
setInterval(() => {}, 1000);
