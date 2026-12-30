// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The Argon2id worker thread (`../hasher.ts` starts it): the 100 to 200 ms and 64 MiB of a hash never run on the HTTP
// server's event loop. Erasable TypeScript with no relative imports (`node --experimental-strip-types` runs this file
// in source form); the build bundles it to `dist/workers/auth-argon2.mjs`. `handle` is exported so the tests run it in
// the test's own thread; in the worker thread the file serves its port.
import { randomBytes } from 'node:crypto';
import { parentPort } from 'node:worker_threads';
import { argon2Verify, argon2id } from 'hash-wasm';

export interface HashRequest {
  id: number;
  op: 'hash';
  secret: string;
  memoryKiB: number;
  iterations: number;
  parallelism: number;
}
export interface VerifyRequest {
  id: number;
  op: 'verify';
  hash: string;
  secret: string;
}
export type Reply = { id: number; value: string | boolean } | { id: number; error: string };

export async function handle(message: HashRequest | VerifyRequest): Promise<Reply> {
  try {
    if (message.op === 'hash') {
      const value = await argon2id({
        password: message.secret,
        salt: randomBytes(16),
        parallelism: message.parallelism,
        iterations: message.iterations,
        memorySize: message.memoryKiB,
        hashLength: 32,
        outputType: 'encoded',
      });
      return { id: message.id, value };
    }
    try {
      return {
        id: message.id,
        value: await argon2Verify({ password: message.secret, hash: message.hash }),
      };
    } catch {
      return { id: message.id, value: false }; // a hash it cannot read
    }
  } catch (error) {
    // The reply names the failure, never the secret.
    return { id: message.id, error: error instanceof Error ? error.name : 'Error' };
  }
}

const port = parentPort;
if (port)
  port.on('message', async (message: HashRequest | VerifyRequest) =>
    port.postMessage(await handle(message)),
  );
