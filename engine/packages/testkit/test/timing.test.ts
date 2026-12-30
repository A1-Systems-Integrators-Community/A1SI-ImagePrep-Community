// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it } from 'vitest';
import { withinBudget } from '../src/timing.js';

/** A clock whose readings are start and end of each run in turn: run i lasts `steps[i]` ms. */
function clock(steps: number[]) {
  const readings: number[] = [];
  let t = 0;
  for (const step of steps) {
    readings.push(t, t + step);
    t += step;
  }
  let i = 0;
  return () => readings[i++]!;
}

describe('withinBudget', () => {
  it('returns the result of a run inside the budget, and runs once when the first is fast', () => {
    let runs = 0;
    const out = withinBudget(() => ++runs, 100, { now: clock([5]) });
    expect([out, runs]).toEqual([1, 1]);
  });

  it('runs again only after a slow run, and takes the first fast one', () => {
    let runs = 0;
    const out = withinBudget(() => ++runs, 100, { now: clock([500, 700, 5]) });
    expect([out, runs]).toEqual([3, 3]);
  });

  it('fails, naming every time, when every run is over the budget', () => {
    let runs = 0;
    expect(() =>
      withinBudget(() => ++runs, 100, { tries: 3, now: clock([500, 700, 900]) }),
    ).toThrow(/all 3 runs: 500, 700, 900 ms/);
    expect(runs).toBe(3);
  });

  it('never runs again for a run that throws', () => {
    let runs = 0;
    expect(() =>
      withinBudget(() => {
        runs++;
        throw new Error('boom');
      }, 100),
    ).toThrow('boom');
    expect(runs).toBe(1);
  });

  it('measures with the real clock by default', () => {
    expect(withinBudget(() => 'x', 10_000)).toBe('x');
  });
});
