// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A parse worker that misbehaves on request: the marker it finds in the staged upload says how. Stands in for a parser a
// crafted file has sent into a loop or taken over (the two answers no real file can be relied on to produce).
import { readFileSync } from 'node:fs';
import { serveWorker } from '@imageprep/procs';

serveWorker(() => {
  const bytes = readFileSync('upload.bin');
  if (bytes.includes('HOSTILE-HANG')) for (;;);
  if (bytes.includes('HOSTILE-DIE')) process.exit(3);
  if (bytes.includes('HOSTILE-THROW')) throw new Error('secret-path-in-a-message');
  // an answer of the wrong shape
  return { ok: true, width: -1, height: 'many' };
});
