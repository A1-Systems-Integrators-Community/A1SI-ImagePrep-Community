// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * What the system is told while work runs. The computer is kept from going to sleep by itself: a batch left alone
 * overnight is to be done in the morning (the screen may go dark, and a closed lid or "Sleep" still sleeps; the engine's
 * time limits allow for that, `engine/packages/procs/src/awake.ts`). And how far the work has got is shown on the taskbar
 * and the Dock, for whoever is in another window meanwhile.
 */
import type { EngineWork } from './bridge/main-call';
import type { TransferProgress } from './bridge/progress';

export interface KeepAwakeDeps {
  /** An import, export, download or restore is under way. */
  working(): boolean;
  /** What the engine's queue holds; null when it can't say. */
  queued(): Promise<EngineWork | null>;
  /** Asks the system to stay awake; returns what lets go of it. */
  hold(): () => void;
  /** Hears how far the queue's jobs have got, 0 to 1; null when there are none. */
  progress?(share: number | null): void;
  /** How often it looks: a computer sleeps after minutes, not seconds, and work shorter than this needs no mark. */
  everyMs?: number;
  /** And while the queue holds work, whose progress moves. */
  busyMs?: number;
}

/** Looks until the returned function is called, which lets go. */
export function keepAwake(deps: KeepAwakeDeps): () => void {
  const { working, queued, hold, progress, everyMs = 15_000, busyMs = 2_000 } = deps;
  let release: (() => void) | null = null;
  let over = false;
  let timer: NodeJS.Timeout;
  const later = (ms: number) => {
    timer = setTimeout(() => void look(), ms);
    timer.unref();
  };
  const look = async () => {
    const queue = await queued().catch(() => null);
    if (over) return;
    // An engine that doesn't say, or is being replaced, changes nothing
    if (working() || queue?.busy) release ??= hold();
    else if (queue) {
      release?.();
      release = null;
    }
    if (queue) progress?.(queue.busy ? queue.progress : null);
    later(queue?.busy ? busyMs : everyMs);
  };
  later(everyMs);
  return () => {
    over = true;
    clearTimeout(timer);
    release?.();
    release = null;
  };
}

/** The window's `setProgressBar`: below 0 takes the mark away, above 1 says that something runs and not how far. */
const NOTHING = -1;
const SOMETHING = 2;

/** The one mark for both: a transfer, which someone is waiting for, comes before the queue's jobs. */
export function progressMark(set: (value: number) => void) {
  let transfer: number | null = null;
  let jobs: number | null = null;
  let shown = NOTHING;
  const show = () => {
    const value = transfer ?? jobs ?? NOTHING;
    if (value !== shown) set(value);
    shown = value;
  };
  return {
    transfer(state: TransferProgress | null): void {
      if (state === null) transfer = null;
      else transfer = state.total ? Math.min(1, state.done / state.total) : SOMETHING;
      show();
    },
    jobs(share: number | null): void {
      jobs = share;
      show();
    },
  };
}
