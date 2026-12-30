// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Remove the local account of the stack under test: the engine's development-only route
 * `POST /dev-test/reset-local-account/`, which the test launcher (`--dev-test-port`, `IMAGEPREP_ENV=development`)
 * serves and a packaged engine does not. Run by `helpers/account.ts` as a child so the synchronous `resetAccount()`
 * keeps its shape.
 *
 * The launch token is read from `.dev/launch-token` here and goes in one header; it is never printed.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 8013; // e2e/engine/stack.mjs PORTS

let token;
try {
  token = fs.readFileSync(path.join(ROOT, '.dev', 'launch-token'), 'utf8').trim();
} catch {
  console.error('no .dev/launch-token: run `make desktop-token`');
  process.exit(1);
}
try {
  const res = await fetch(`http://127.0.0.1:${PORT}/dev-test/reset-local-account/`, {
    method: 'POST',
    headers: { 'X-ImagePrep-Launch-Token': token },
    signal: AbortSignal.timeout(30_000),
  });
  if (res.status !== 200) {
    console.error(`reset-local-account answered ${res.status}`);
    process.exit(1);
  }
  const body = await res.json();
  console.log(body.removed ? 'Local account removed.' : 'There is no local account.');
} catch (error) {
  console.error(`reset-local-account failed: ${error instanceof Error ? error.name : 'error'}`);
  process.exit(1);
}
