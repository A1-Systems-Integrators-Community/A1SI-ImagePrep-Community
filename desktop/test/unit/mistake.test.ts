// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onLostPromise, onMistake } from '../../src/mistake';

const setup = (choice: 'again' | 'quit' = 'quit') => {
  const deps = {
    ask: vi.fn((): 'again' | 'quit' => choice),
    again: vi.fn(),
    quit: vi.fn(),
    end: vi.fn(),
    log: vi.fn(),
  };
  return { deps, mistake: onMistake(deps) };
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('an error nobody caught', () => {
  it('is logged with where it was, said once, and the app closes', () => {
    const { deps, mistake } = setup();
    mistake(new Error('the first'));
    mistake(new Error('one more on the way out'));
    expect(deps.ask).toHaveBeenCalledTimes(1);
    expect(deps.quit).toHaveBeenCalledTimes(1);
    expect(deps.again).not.toHaveBeenCalled();
    expect(deps.log.mock.calls[0]?.[0]).toMatch(/the first\n\s+at .*mistake\.test/);
    expect(deps.log).toHaveBeenCalledTimes(2);
  });

  it('opens the app again when the person asks for it', () => {
    const { deps, mistake } = setup('again');
    mistake('not even an error');
    expect(deps.again).toHaveBeenCalledTimes(1);
    expect(deps.quit).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith('[shell] an error nobody caught: not even an error');
  });

  it('gives closing longer than the engine has to stop (12 s), and no more than that', () => {
    const { deps, mistake } = setup();
    mistake(new Error('x'));
    vi.advanceTimersByTime(12_500);
    expect(deps.end).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_500);
    expect(deps.end).toHaveBeenCalledTimes(1);
  });

  it('ends at once when it cannot even be said', () => {
    const { deps, mistake } = setup();
    deps.ask.mockImplementation(() => {
      throw new Error('no dialogs any more');
    });
    mistake(new Error('x'));
    expect(deps.end).toHaveBeenCalledTimes(1);
  });
});

it('a promise that failed with nobody waiting is only logged', () => {
  const log = vi.fn();
  onLostPromise(log)(new Error('late'));
  expect(log.mock.calls[0]?.[0]).toContain('a failure nobody handled: Error: late');
});
