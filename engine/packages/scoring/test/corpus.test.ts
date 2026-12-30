// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { sharpCodec } from '../src/codec.js';
import { computeHeuristicScore } from '../src/score.js';
import { limit } from '../../../test/machine.mjs';

interface Expected {
  score?: number;
  tests?: Record<string, number | null>;
  error?: string;
}

const dir = new URL('./corpus/', import.meta.url);
const expected = JSON.parse(readFileSync(new URL('scores.json', dir), 'utf8')) as Record<
  string,
  Expected
>;
// The scorer's entries of accepted.json: the ones whose test is this file
const THIS_TEST = 'packages/scoring/test/corpus.test.ts';
const accepted = (
  JSON.parse(
    readFileSync(new URL('../../../conformance/accepted.json', import.meta.url), 'utf8'),
  ) as { accepted: { id: string; test?: string; file?: string; maxDiff?: number }[] }
).accepted.filter((a) => a.test === THIS_TEST) as {
  id: string;
  file: string;
  maxDiff: number;
  maxTestDiff?: Record<string, number>;
}[];
const acceptedFor = (name: string) => accepted.find((a) => a.file === name);

/** The app's verdict bands (`AiScorePanel`): natural below 0.3, moderate up to 0.6, high above. */
const band = (s: number): number => (s < 0.3 ? 0 : s <= 0.6 ? 1 : 2);

describe('the scorer against the reference scores on the corpus (class S)', () => {
  const agree: boolean[] = [];
  let worstAll = 0;

  it('names each accepted difference it replays, and each names a corpus file', () => {
    // S-02 (16-bit gray scaled, not clipped). The AVIF and Adobe RGB files are within the default limits
    // (largest test difference 0.012)
    expect(accepted.map((a) => a.id)).toEqual(['S-02']);
    for (const a of accepted) expect(expected[a.file], a.id).toBeDefined();
  });

  for (const [name, want] of Object.entries(expected)) {
    if (want.error) continue;
    // Each case runs the whole scorer (ten tests, FFTs, wavelets) on one file. On a healthy CI run the slowest file
    // (fixtures_large.png) took 9 s on Linux, 5 s on macOS and 18.5 s on Windows, whose runner is 2 to 4 times slower
    // than the others: the default 20 s is one slow minute away from failing there. An explicit bound per case, not a
    // global one; a hung scorer still ends at a minute.
    it(name, { timeout: limit(60_000) }, async () => {
      const bytes = new Uint8Array(readFileSync(new URL(name, dir)));
      const got = await computeHeuristicScore(bytes, { codec: sharpCodec });
      const exception = acceptedFor(name);
      const limit = exception ? exception.maxDiff : 0.005;
      let testOver = false;
      for (const t of got.tests) {
        const w = want.tests?.[t.key];
        if (t.skipped) {
          expect(w ?? null).toBeNull();
          continue;
        }
        // every test is bounded: 0.02, or the bound the accepted entry names for it
        const d = Math.abs((t.score as number) - (w as number));
        const bound = exception?.maxTestDiff?.[t.key] ?? 0.02;
        expect(d, `${name} ${t.key}`).toBeLessThanOrEqual(bound);
        if (d > 0.02) testOver = true;
      }
      const diff = Math.abs(got.score - (want.score as number));
      expect(diff, `${name} composite`).toBeLessThanOrEqual(limit);
      if (exception) {
        // an entry that covers nothing is stale (delete it from accepted.json): it must be what lets this file pass
        expect(diff > 0.005 || testOver, `${exception.id} covers nothing`).toBe(true);
      }
      if (!exception) worstAll = Math.max(worstAll, diff);
      agree.push(band(got.score) === band(want.score as number));
    });
  }

  afterAll(() => {
    // class S: the same verdict band on at least 95% of the corpus
    expect(agree.filter(Boolean).length / agree.length).toBeGreaterThanOrEqual(0.95);
    expect(worstAll).toBeLessThanOrEqual(0.005);
  });
});
