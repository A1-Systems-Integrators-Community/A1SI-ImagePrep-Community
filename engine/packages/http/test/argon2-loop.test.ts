// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Argon2id stays off the event loop: the engine answers while a password is hashed.
import { argon2idHasher } from '@imageprep/auth';
import { describe, expect, it } from 'vitest';
import { HOST, call, makeApp } from './helpers.js';

describe('Argon2id and the event loop', () => {
  it('keeps /health/ answering while a password is being hashed', async () => {
    const hasher = argon2idHasher();
    try {
      const api = await makeApp({ hasher });
      await hasher.hash('warm up the wasm module');
      let finished = false;
      const setup = call(api.app, {
        method: 'POST',
        url: '/api/v1/local/setup/',
        payload: { password_protected: true, password: 'correct horse battery' },
      }).then((r) => {
        finished = true;
        return r;
      });
      let answeredWhileHashing = 0;
      while (!finished) {
        const health = await call(api.app, {
          method: 'GET',
          url: '/health/',
          headers: { host: HOST },
        });
        expect(health.statusCode).toBe(200);
        if (!finished) answeredWhileHashing++;
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect((await setup).statusCode).toBe(201);
      // Setup hashes twice (the password and the recovery code), about 100 ms each: dozens of answers fit in that.
      expect(answeredWhileHashing).toBeGreaterThan(5);
    } finally {
      await hasher.close?.();
    }
  });
});
