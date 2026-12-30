// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it, vi } from 'vitest';
import { onPageGone, onPageStuck } from '../../src/page-crash';

function setup(choice: 'reload' | 'quit' = 'reload') {
  const calls: string[] = [];
  const state = { alive: true };
  let answer: (value: 'reload' | 'quit') => void = () => {};
  const gone = onPageGone({
    ask: () => {
      calls.push('ask');
      return new Promise((resolve) => (answer = resolve));
    },
    reload: () => calls.push('reload'),
    quit: () => calls.push('quit'),
    alive: () => state.alive,
    log: (line) => calls.push(line),
  });
  return { calls, state, gone, answer: () => answer(choice) };
}

describe('onPageGone', () => {
  it('says so, and loads the page again when asked to', async () => {
    const { calls, gone, answer } = setup('reload');
    const done = gone('crashed');
    answer();
    await done;
    expect(calls).toEqual(['[shell] page process gone: crashed', 'ask', 'reload']);
  });

  it('quits when asked to', async () => {
    const { calls, gone, answer } = setup('quit');
    const done = gone('oom');
    answer();
    await done;
    expect(calls.at(-1)).toBe('quit');
  });

  it('asks once while a dialog is open, and again for a later crash', async () => {
    const { calls, gone, answer } = setup();
    const first = gone('crashed');
    await gone('crashed');
    answer();
    await first;
    const second = gone('killed');
    answer();
    await second;
    expect(calls.filter((call) => call === 'ask')).toHaveLength(2);
  });

  it('ignores a clean exit and a window that is gone', async () => {
    const { calls, state, gone } = setup();
    await gone('clean-exit');
    state.alive = false;
    await gone('crashed');
    expect(calls).toEqual([]);
  });

  it('does nothing if the window went while the dialog was open', async () => {
    const { calls, state, gone, answer } = setup();
    const done = gone('crashed');
    state.alive = false;
    answer();
    await done;
    expect(calls).not.toContain('reload');
  });
});

describe('onPageStuck', () => {
  const setup = (choices: ('wait' | 'reload')[]) => {
    const state = { alive: true };
    const signals: AbortSignal[] = [];
    const deps = {
      ask: vi.fn((answered: AbortSignal) => {
        signals.push(answered);
        const choice = choices.shift();
        // Left open, as the native dialog is, until the page answers: that counts as Cancel, which is "Wait"
        if (!choice)
          return new Promise<'wait'>((resolve) =>
            answered.addEventListener('abort', () => resolve('wait')),
          );
        return Promise.resolve(choice);
      }),
      reload: vi.fn(),
      alive: () => state.alive,
      log: vi.fn(),
      againMs: 5,
    };
    return { deps, state, signals, page: onPageStuck(deps) };
  };

  it('ends the page and loads it again when asked to, and can be stuck once more', async () => {
    const { deps, page } = setup(['reload', 'reload']);
    await page.stuck();
    expect(deps.reload).toHaveBeenCalledTimes(1);
    await page.stuck();
    expect(deps.reload).toHaveBeenCalledTimes(2);
  });

  it('asks again after a while when the person waits and the page still hangs', async () => {
    const { deps, page } = setup(['wait', 'wait', 'reload']);
    await page.stuck();
    expect(deps.ask).toHaveBeenCalledTimes(3);
    expect(deps.reload).toHaveBeenCalledTimes(1);
  });

  it('closes the dialog and reloads nothing once the page answers', async () => {
    const { deps, page, signals } = setup([]);
    const asked = page.stuck();
    page.answers();
    await asked;
    expect(signals[0]?.aborted).toBe(true);
    expect(deps.reload).not.toHaveBeenCalled();
  });

  it('asks no more when the page answers while the person waits', async () => {
    const { deps, page } = setup(['wait']);
    const asked = page.stuck();
    await Promise.resolve();
    page.answers();
    await asked;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(deps.ask).toHaveBeenCalledTimes(1);
  });

  it('shows one dialog at a time, and none over a window that is gone', async () => {
    const { deps, page, state } = setup([]);
    const asked = page.stuck();
    void page.stuck();
    expect(deps.ask).toHaveBeenCalledTimes(1);
    state.alive = false;
    page.answers();
    await asked;
    await page.stuck();
    expect(deps.ask).toHaveBeenCalledTimes(1);
  });
});
