// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The seeded random source. The stream is the engine's own (a new seeded baseline, so no other generator's
// values are reproduced). The rule: the seed is a stable hash of the source bytes, never a per-process value, so the
// same key gives the same stream in any process.
import { createHash } from 'node:crypto';
import type { Rng } from './types.js';

/** The first four bytes of the SHA-256 of `key`, big-endian (`stable_hash32`). */
export function stableHash32(key: string): number {
  return createHash('sha256').update(key).digest().readUInt32BE(0);
}

export const SEED_XOR = 0x41315349;

function splitmix32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x9e3779b9) >>> 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  };
}

/** xoshiro128** seeded by splitmix32: 128 bits of state, fully determined by the 32-bit seed. */
export function createRng(seedKey: string): Rng {
  const sm = splitmix32((stableHash32(seedKey) ^ SEED_XOR) >>> 0);
  const s = [sm(), sm(), sm(), sm()] as [number, number, number, number];
  const rotl = (x: number, k: number) => ((x << k) | (x >>> (32 - k))) >>> 0;
  const u32 = (): number => {
    const result = Math.imul(rotl(Math.imul(s[1], 5) >>> 0, 7), 9) >>> 0;
    const t = (s[1] << 9) >>> 0;
    s[2] ^= s[0];
    s[3] ^= s[1];
    s[1] ^= s[2];
    s[0] ^= s[3];
    s[2] ^= t;
    s[3] = rotl(s[3], 11);
    return result;
  };
  let spare: number | null = null;
  const next = (): number => ((u32() >>> 5) * 67108864 + (u32() >>> 6)) / 9007199254740992;
  return {
    next,
    normal(sigma: number): number {
      if (spare !== null) {
        const v = spare;
        spare = null;
        return v * sigma;
      }
      // Box-Muller, polar form
      for (;;) {
        const u = 2 * next() - 1;
        const v = 2 * next() - 1;
        const q = u * u + v * v;
        if (q > 0 && q < 1) {
          const m = Math.sqrt((-2 * Math.log(q)) / q);
          spare = v * m;
          return u * m * sigma;
        }
      }
    },
    int(lo: number, hi: number): number {
      return lo + Math.floor(next() * (hi - lo + 1));
    },
  };
}
