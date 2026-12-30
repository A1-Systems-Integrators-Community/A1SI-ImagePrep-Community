// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAccount } from './helpers/account';
import { apiUrl, launchFetch } from './helpers/api';
import { suiteModule } from './helpers/suite-module';
import { STACK } from './helpers/stack';
import { generateTestImage } from './helpers/test-image';

async function waitForService(request: () => Promise<Response>, label: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const interval = 2_000;
  let last = 'no answer';

  while (Date.now() < deadline) {
    try {
      const res = await request();
      if (res.ok) {
        console.log(`[setup] ${label} is ready`);
        return;
      }
      last = `HTTP ${res.status}`;
    } catch {
      last = 'no answer';
    }
    await new Promise((r) => setTimeout(r, interval));
  }

  throw new Error(`[setup] ${label} did not become ready within ${timeoutMs}ms (${last})`);
}

export default async function globalSetup(): Promise<void> {
  console.log(`[setup] Stack: ${STACK.name} (${STACK.frontendUrl})`);
  console.log('[setup] Waiting for services...');

  // The API through the frontend's origin, with the launch token, as every spec uses it.
  const health = () => launchFetch(apiUrl('/health/'), { signal: AbortSignal.timeout(5_000) });
  await waitForService(() => fetch(STACK.frontendUrl, { signal: AbortSignal.timeout(5_000) }), 'Frontend');
  await waitForService(health, 'Backend');

  const { git_sha: sha } = (await (await health()).json()) as { git_sha?: string };
  process.env.E2E_API_GIT_SHA = sha || 'unknown'; // the reporter runs in this process and prints it
  console.log(`[setup] API commit: ${sha || 'unknown'}`);

  console.log('[setup] Replacing the local account with one without a password...');
  await openAccount();
  await (await suiteModule()).checkStack?.();

  // test-image.png is generated (gitignored); the other fixtures are committed.
  await generateTestImage();

  // Verify test fixtures exist
  const fixtureDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
  const requiredFixtures = [
    'test-image.png',
    'test-photo.jpg',
    'test-portrait.jpg',
    'test-landscape.png',
    'test-large.jpg',
    'test-photo.webp',
    'test-corrupt.jpg',
    'test-empty.png',
    'test-invalid.txt',
    'test-square.png',
  ];
  const missingFixtures = requiredFixtures.filter(
    (f) => !fs.existsSync(path.join(fixtureDir, f)),
  );
  if (missingFixtures.length > 0) {
    // Fail here: a missing fixture otherwise fails every import test and skips everything after it.
    throw new Error(
      `[setup] Missing E2E fixtures (they are committed: restore them from git): ${missingFixtures.join(', ')}`,
    );
  }

  console.log('[setup] Global setup complete.');
}
