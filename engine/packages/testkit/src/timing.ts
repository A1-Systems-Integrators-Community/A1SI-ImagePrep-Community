// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A time bound that does not depend on how fast or how busy the machine is, for the tests that prove an algorithm is
// not quadratic (or a refusal is not a long computation): the failure they guard against costs seconds to hours, so a
// stall (a GC pause, a starved CI runner, a descheduled process) hits one run and a bad algorithm hits all of them.

export type Now = () => number;

/**
 * Runs `fn` up to `tries` times and returns the first result that came back within `budgetMs`. Fails, naming every
 * time, only when all runs were over the budget. Not a retry for a flaky result: `fn` runs again only for being slow,
 * and a run that throws fails at once.
 */
export function withinBudget<T>(
  fn: () => T,
  budgetMs: number,
  options: { tries?: number; now?: Now } = {},
): T {
  const tries = options.tries ?? 3;
  const now = options.now ?? (() => performance.now());
  const took: number[] = [];
  for (let i = 0; i < tries; i++) {
    const started = now();
    const result = fn();
    const ms = now() - started;
    if (ms < budgetMs) return result;
    took.push(Math.round(ms));
  }
  throw new Error(`over the ${budgetMs} ms budget on all ${tries} runs: ${took.join(', ')} ms`);
}
