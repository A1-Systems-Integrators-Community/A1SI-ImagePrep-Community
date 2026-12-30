// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** Closing the window: quit when nothing runs, wait in the tray while something does. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTrayWait, type TrayActions } from '../../src/tray';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const tick = () => vi.advanceTimersByTimeAsync(2000);
const settle = () => vi.advanceTimersByTimeAsync(0);

function setup() {
  const state = { working: false, queued: false as boolean | null, shown: false, ready: true };
  const icons: { actions: TrayActions; destroyed: boolean }[] = [];
  const deps = {
    working: () => state.working,
    queued: vi.fn(async () => state.queued),
    shown: () => state.shown,
    ready: () => state.ready,
    hide: vi.fn(),
    open: vi.fn(),
    quit: vi.fn(),
    icon: (actions: TrayActions) => {
      const icon = { actions, destroyed: false };
      icons.push(icon);
      return { destroy: () => (icon.destroyed = true) };
    },
  };
  const wait = createTrayWait(deps);
  const close = async () => {
    const event = { preventDefault: vi.fn() };
    wait.closing(event);
    await settle();
    return event.preventDefault.mock.calls.length > 0;
  };
  return { state, deps, wait, icons, close };
}

describe('closing the window', () => {
  it('quits when nothing runs, with no tray', async () => {
    const { deps, icons, close } = setup();
    await close();
    expect(deps.quit).toHaveBeenCalledTimes(1);
    expect(deps.hide).not.toHaveBeenCalled();
    expect(icons).toHaveLength(0);
  });

  it.each([
    ['a queued job', { queued: true }],
    ['work of this process', { working: true }],
    ['work of this process, whatever the engine says', { working: true, queued: null }],
  ])('hides into the tray during %s', async (_name, running) => {
    const { state, deps, icons, close } = setup();
    Object.assign(state, running);
    expect(await close()).toBe(true);
    expect(deps.hide).toHaveBeenCalledTimes(1);
    expect(icons).toHaveLength(1);
    expect(deps.quit).not.toHaveBeenCalled();
  });

  it('quits when there is no engine: what it had queued runs at the next start', async () => {
    const { state, deps, close } = setup();
    Object.assign(state, { queued: null, ready: false });
    await close();
    expect(deps.quit).toHaveBeenCalledTimes(1);
  });

  it('waits for an engine that is there and doesn’t answer', async () => {
    const { state, deps, icons, close } = setup();
    state.queued = null;
    await close();
    expect(deps.quit).not.toHaveBeenCalled();
    expect(icons).toHaveLength(1);
  });

  it('decides once, however often it is closed meanwhile', async () => {
    const { state, deps, wait, icons } = setup();
    state.queued = true;
    const event = { preventDefault: vi.fn() };
    wait.closing(event);
    wait.closing(event);
    await settle();
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
    expect(icons).toHaveLength(1);
    expect(deps.queued).toHaveBeenCalledTimes(1);
  });

  it('lets the window close once the app is quitting', async () => {
    const { state, wait, close, deps } = setup();
    state.queued = true;
    wait.quitting();
    expect(await close()).toBe(false);
    expect(deps.hide).not.toHaveBeenCalled();
  });
});

describe('waiting in the tray', () => {
  it('quits after the work ends, on the second idle answer', async () => {
    const { state, deps, close } = setup();
    state.queued = true;
    await close();
    await tick();
    state.queued = false;
    await tick();
    expect(deps.quit).not.toHaveBeenCalled();
    await tick();
    expect(deps.quit).toHaveBeenCalledTimes(1);
  });

  it('starts counting again when work is queued in between, and waits for an engine that is gone', async () => {
    const { state, deps, close } = setup();
    state.queued = true;
    await close();
    for (const answer of [false, true, false, null, null, false]) {
      state.queued = answer;
      await tick();
    }
    expect(deps.quit).not.toHaveBeenCalled();
    await tick();
    expect(deps.quit).toHaveBeenCalledTimes(1);
  });

  it('makes the icon before the window goes, and says whether it waits', async () => {
    const { state, deps, wait, close } = setup();
    const order: string[] = [];
    const icon = deps.icon;
    deps.icon = (actions) => {
      order.push('icon');
      return icon(actions);
    };
    deps.hide.mockImplementation(() => order.push('hide'));
    state.queued = true;
    expect(wait.waiting()).toBe(false);
    await close();
    expect(order).toEqual(['icon', 'hide']);
    expect(wait.waiting()).toBe(true);
  });

  it('offers Open, which ends the icon at once, and Quit', async () => {
    const { state, deps, icons, close } = setup();
    state.queued = true;
    await close();
    icons[0]?.actions.quit();
    expect(deps.quit).toHaveBeenCalledTimes(1);
    icons[0]?.actions.open();
    expect(deps.open).toHaveBeenCalledTimes(1);
    expect(icons[0]?.destroyed).toBe(true);
  });

  it('ends when the window is back by another route: no quit, though the work is done', async () => {
    const { state, deps, icons, close } = setup();
    state.queued = true;
    await close();
    state.shown = true;
    state.queued = false;
    await tick();
    await tick();
    expect(icons[0]?.destroyed).toBe(true);
    expect(deps.quit).not.toHaveBeenCalled();
  });

  it('asks again when closed before it saw the window come back', async () => {
    const { state, icons, close } = setup();
    state.queued = true;
    await close();
    await close();
    expect(icons.map((icon) => icon.destroyed)).toEqual([true, false]);
  });

  it('drops an answer that arrives after the wait ended, before or during it', async () => {
    const { deps, wait, icons } = setup();
    let answer: (value: boolean) => void = () => {};
    deps.queued.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
    wait.closing({ preventDefault: () => {} });
    wait.quitting();
    answer(false);
    await settle();
    expect(deps.quit).not.toHaveBeenCalled();
    expect(icons).toHaveLength(0);
  });

  it('drops a poll’s answer after Open', async () => {
    const { deps, icons, close } = setup();
    deps.queued.mockResolvedValueOnce(true);
    let answer: (value: boolean) => void = () => {};
    deps.queued.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
    await close();
    await tick();
    icons[0]?.actions.open();
    answer(false);
    await tick();
    await tick();
    expect(deps.quit).not.toHaveBeenCalled();
  });
});
