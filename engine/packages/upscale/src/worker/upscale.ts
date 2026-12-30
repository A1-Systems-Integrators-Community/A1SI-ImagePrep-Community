// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The `upscale` worker (bundled to dist/workers/upscale-upscale.mjs): one request, run under the `upscale` profile
// (addons for onnxruntime-node and sharp; reads of its folder, the model's folder and the natives).
import { serveWorker } from '@imageprep/procs';
import { createHandler } from '../handler.js';
import type { OrtLike } from '../session.js';

serveWorker(
  createHandler({
    loadOrt: async () => (await import('onnxruntime-node')) as unknown as OrtLike,
  }),
);
