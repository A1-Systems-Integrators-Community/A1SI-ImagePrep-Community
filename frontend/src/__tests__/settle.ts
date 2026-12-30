// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { act } from '@testing-library/react';

/**
 * Let the async work a render or a click started finish inside act: every promise callback runs
 * before a zero-delay timer does, so the state updates it makes land, and can be checked, before
 * the test ends (no "not wrapped in act" warning).
 *
 * **It never resolves under fake timers** (`vi.useFakeTimers()`): the timer it waits for never
 * fires, so the test hangs until its timeout. There, advance the clock inside act instead
 * (`await act(() => vi.advanceTimersByTimeAsync(ms))`).
 */
export function settle(): Promise<void> {
  return act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}
