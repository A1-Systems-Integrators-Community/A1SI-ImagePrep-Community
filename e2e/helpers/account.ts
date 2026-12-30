// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The suite's stack (a data folder of its own) has one local account: global setup makes it, without a password,
 * which every spec signs in to silently, and auth.spec puts that back after its password flows.
 *
 * Resetting deactivates the old user and leaves its library rows out of reach (`reset-account.mjs`).
 */
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { forgetSession, localRequest } from './api';
import { forgetOrganization } from './data';

const RESET = path.join(path.dirname(fileURLToPath(import.meta.url)), 'reset-account.mjs');

export const ACCOUNT_NAME = 'E2E Test';

/** No account: the app shows first-run setup. */
export function resetAccount(): void {
  try {
    execFileSync(process.execPath, [RESET], { timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    const stderr = (err as { stderr?: Buffer }).stderr?.toString() ?? '';
    throw new Error(`[account] Resetting the local account failed: ${stderr.trim()}`);
  }
  forgetSession();
  forgetOrganization();
}

/** Replace whatever account there is with one without a password. */
export async function openAccount(): Promise<void> {
  resetAccount();
  const { status, body } = await localRequest('setup/', { password_protected: false, name: ACCOUNT_NAME });
  if (status !== 201) throw new Error(`[account] Setup failed: ${status} ${String(body?.code)}`);
}
