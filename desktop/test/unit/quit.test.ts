// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it, vi } from 'vitest';
import { holdQuitUntilStopped } from '../../src/quit';

const event = () => ({ preventDefault: vi.fn() });

describe('quitting', () => {
  it('is held, for every attempt, until the sidecar has stopped', async () => {
    let finish = () => {};
    const stop = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const quit = vi.fn();
    const handler = holdQuitUntilStopped(() => stop, quit);

    const first = event();
    const second = event();
    handler(first);
    handler(second);
    expect(first.preventDefault).toHaveBeenCalled();
    expect(second.preventDefault).toHaveBeenCalled();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(quit).not.toHaveBeenCalled();

    finish();
    await vi.waitFor(() => expect(quit).toHaveBeenCalled());
    const last = event();
    handler(last);
    expect(last.preventDefault).not.toHaveBeenCalled();
  });

  it('is not held when there is no sidecar', () => {
    const quitting = event();
    holdQuitUntilStopped(() => null, vi.fn())(quitting);
    expect(quitting.preventDefault).not.toHaveBeenCalled();
  });
});
