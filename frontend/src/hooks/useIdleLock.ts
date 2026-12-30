// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect } from 'react';
import { reportActivity } from '@/api/local';
import { useSessionStore } from '@/store/session';

const REPORT_EVERY_MS = 60_000;
const CHECK_EVERY_MS = 5_000;
const INPUT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'] as const;

/**
 * Lock the app after `idleMinutes` without input (null: never). Only real input counts: it is
 * reported to the API at most once a minute (every half timeout when that is shorter), with a last
 * report for input that fell inside the minute, so the API's own timeout runs from the same
 * moment. Polling reports nothing.
 */
export function useIdleLock(idleMinutes: number | null): void {
  useEffect(() => {
    if (!idleMinutes) return;
    const limit = idleMinutes * 60_000;
    const gap = Math.min(REPORT_EVERY_MS, limit / 2);
    let lastInput = Date.now();
    let lastReport = 0;
    let pending: ReturnType<typeof setTimeout> | null = null;
    let locked = false;

    const report = () => {
      pending = null;
      lastReport = Date.now();
      // A 401 is handled by the API client; anything else is retried by the next input.
      reportActivity().catch(() => {});
    };
    const lockIfIdle = () => {
      if (locked || Date.now() - lastInput < limit) return locked;
      locked = true;
      void useSessionStore.getState().lock();
      return true;
    };
    const onInput = () => {
      // The first touch after the computer slept must not extend a session that is over.
      if (lockIfIdle()) return;
      lastInput = Date.now();
      if (pending) return;
      const wait = lastReport + gap - lastInput;
      if (wait <= 0) report();
      else pending = setTimeout(report, wait);
    };

    for (const name of INPUT_EVENTS) {
      window.addEventListener(name, onInput, { passive: true, capture: true });
    }
    const timer = setInterval(lockIfIdle, CHECK_EVERY_MS);
    return () => {
      for (const name of INPUT_EVENTS) {
        window.removeEventListener(name, onInput, { capture: true });
      }
      clearInterval(timer);
      if (pending) clearTimeout(pending);
    };
  }, [idleMinutes]);
}
