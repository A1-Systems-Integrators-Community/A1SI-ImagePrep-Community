// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Time awake. A limit on work is a limit on running, and a computer that sleeps runs nothing: but on macOS and Windows
 * every clock and timer Node has goes on meanwhile, so an hour's sleep looked like an hour's work, and the picture in hand
 * failed as it woke. This clock is looked at every second, and a longer step counts as `MOST_MS` at most.
 */
const TICK_MS = 1000;
/** A machine under load may be late by seconds; one that slept is not told apart from it below this. */
const MOST_MS = 6000;

export interface AwakeTimeout {
  clear(): void;
  /** What is left of it, in milliseconds; 0 once it is over. */
  left(): number;
}

export interface AwakeClock {
  /** Milliseconds of running since the clock was first asked. */
  now(): number;
  /** Calls `done` once, after this much time awake; it keeps no process alive. */
  after(ms: number, done: () => void): AwakeTimeout;
}

export function awakeClock(clock: () => number = () => performance.now()): AwakeClock {
  let total = 0;
  let last: number | null = null;
  const now = () => {
    const at = clock();
    if (last === null) setInterval(now, TICK_MS).unref();
    else total += Math.max(0, Math.min(at - last, MOST_MS));
    last = at;
    return total;
  };
  const after = (ms: number, done: () => void): AwakeTimeout => {
    const end = now() + ms;
    const left = () => Math.max(0, end - now());
    let timer: NodeJS.Timeout;
    const wait = () => {
      timer = setTimeout(
        () => {
          if (left() > 0) wait();
          else done();
        },
        Math.min(left(), TICK_MS),
      );
      timer.unref();
    };
    wait();
    return { clear: () => clearTimeout(timer), left };
  };
  return { now, after };
}

/** The process's own. */
export const awake = awakeClock();
