// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The built-in parse worker (bundled to dist/workers/procs-parse.mjs): header probes only.
import { serveWorker } from '../child.js';
import { headerOps, parseHandler } from '../parse.js';

serveWorker(parseHandler(headerOps));
