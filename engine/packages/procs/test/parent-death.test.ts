// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * A worker child dies when its host is SIGKILLed (no stray child). `hang` waits in the event loop, where
 * the pipe EOF ends it; `spin` is blocked in a synchronous loop, where only the watchdog thread's parent check can.
 */
import { spawn } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { alive, bundles, removeBundles, until } from './bundle.js';
import { limit } from '../../../test/machine.mjs';

let files = { worker: '', host: '' };
const hosts: number[] = [];
beforeAll(async () => {
  files = await bundles();
});
afterAll(() => {
  removeBundles();
  for (const pid of hosts) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // gone
    }
  }
});

async function hostWithChild(op: string): Promise<{ host: number; child: number }> {
  const host = spawn(process.execPath, [files.host, files.worker, op], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  hosts.push(host.pid ?? 0);
  let out = '';
  host.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
  await until(() => /CHILD \d+\n/.test(out));
  return { host: host.pid ?? 0, child: Number(/CHILD (\d+)/.exec(out)?.[1]) };
}

describe('parent death', () => {
  it.each(['hang', 'spin'])('a worker busy in %s dies with its SIGKILLed host', async (op) => {
    const { host, child } = await hostWithChild(op);
    expect(alive(child)).toBe(true);
    process.kill(host, 'SIGKILL');
    await until(() => !alive(host));
    await until(() => !alive(child), limit(8000));
    expect(alive(child)).toBe(false);
  });
});
