// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The long operations on the library (the imports and exports the shell's main process runs): how far each has got and
// whether it was asked to stop. In memory only, and counts only: no path or file name is ever held here.
// An operation's id is the caller's, so a Cancel can be sent before the request that does the work has arrived. The work
// asks `cancelled()` between units (a file, a row), never inside one, so what it keeps is whole.
import { randomUUID } from 'node:crypto';

export interface TransferStatus {
  /** Files finished; while `total` is null, the pictures found so far. */
  done: number;
  /** Null while not known yet. */
  total: number | null;
  cancelling: boolean;
}

/** What the work behind one request tells of itself, and asks. */
export interface Tracker {
  cancelled(): boolean;
  report(done: number, total: number | null): void;
  /** One more done. */
  step(): void;
}

/** For a caller that neither shows progress nor cancels. */
export const UNTRACKED: Tracker = { cancelled: () => false, report: () => {}, step: () => {} };

export interface Transfer extends Tracker {
  end(): void;
}

/** Cancelled ids remembered: for a Cancel that arrives before its request. */
const REMEMBERED = 64;

export function createTransfers() {
  interface Entry {
    id: string;
    done: number;
    total: number | null;
    cancelling: boolean;
  }
  const running = new Set<Entry>();
  const asked = new Set<string>();
  let stopped = false;
  let idle: (() => void)[] = [];

  return {
    begin(input: {
      /** The caller's id for the operation; one of its own without it. */
      id?: string;
      /** True once nobody is waiting for the answer. */
      gone?: () => boolean;
    }): Transfer {
      const id = input.id ?? randomUUID();
      const entry: Entry = { id, done: 0, total: null, cancelling: stopped || asked.has(id) };
      running.add(entry);
      return {
        cancelled: () => entry.cancelling || input.gone?.() === true,
        report(done, total) {
          entry.done = done;
          entry.total = total;
        },
        step() {
          entry.done += 1;
        },
        end() {
          running.delete(entry);
          if (running.size === 0) {
            for (const resolve of idle) resolve();
            idle = [];
          }
        },
      };
    },

    /** How far an operation has got; null when none of that id is running now. */
    status(id: string): TransferStatus | null {
      for (const entry of running) {
        if (entry.id !== id) continue;
        const { done, total, cancelling } = entry;
        return { done: total === null ? done : Math.min(done, total), total, cancelling };
      }
      return null;
    },

    /** Stops the operation of this id: the one running, or the one still to arrive. It never touches another. */
    cancel(id: string): void {
      asked.delete(id);
      asked.add(id);
      if (asked.size > REMEMBERED) asked.delete(asked.values().next().value!);
      for (const entry of running) if (entry.id === id) entry.cancelling = true;
    },

    /** The engine is closing: everything stops, and this resolves once each has cleaned up after itself. */
    stop(): Promise<void> {
      stopped = true;
      for (const entry of running) entry.cancelling = true;
      if (running.size === 0) return Promise.resolve();
      return new Promise((resolve) => idle.push(resolve));
    },
  };
}

export type Transfers = ReturnType<typeof createTransfers>;
