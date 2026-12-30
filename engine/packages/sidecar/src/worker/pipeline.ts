// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The `pipeline` worker (bundled to dist/workers/sidecar-pipeline.mjs): the operations are `@imageprep/tasks`'
// `pipelineHandler`'s, composed with the modules' worker halves, which `tools/modules.mjs` compiled in.
import { serveWorker } from '@imageprep/procs';
import { pipelineHandler } from '@imageprep/tasks';
import { WORKER_MODULES } from '../modules.worker.generated.js';

serveWorker(pipelineHandler(process.cwd(), WORKER_MODULES));
