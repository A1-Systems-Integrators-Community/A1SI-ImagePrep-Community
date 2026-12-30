// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The upload's parse worker on a slow start: it answers as the real one does, 3 s after it was spawned.
import { serveWorker } from '@imageprep/procs';
import { uploadParseHandler } from '../../src/upload-parse.js';

await new Promise((resolve) => setTimeout(resolve, 3000));
serveWorker(uploadParseHandler());
