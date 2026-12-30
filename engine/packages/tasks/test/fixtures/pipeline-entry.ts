// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A `pipeline` worker with no module: the engine's own operations (the sidecar's entry composes the modules,
// `sidecar/src/worker/pipeline.ts`).
import { serveWorker } from '@imageprep/procs';
import { pipelineHandler } from '../../src/pipeline-worker.js';

serveWorker(pipelineHandler());
