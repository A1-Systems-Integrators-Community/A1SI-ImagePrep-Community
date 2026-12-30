// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The upload's parse worker (bundled to dist/workers/tasks-upload.mjs): the operations are `upload-parse.ts`'s.
import { serveWorker } from '@imageprep/procs';
import { uploadParseHandler } from '../upload-parse.js';

serveWorker(uploadParseHandler());
