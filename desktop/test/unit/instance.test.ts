// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it, vi } from 'vitest';
import {
  holdSingleInstance,
  raise,
  revealHidden,
  revealingFirst,
  type InstanceApp,
  type Raisable,
} from '../../src/instance';

function fakeWindow(state: { minimized?: boolean; destroyed?: boolean } = {}) {
  const calls: string[] = [];
  const window: Raisable = {
    isDestroyed: () => state.destroyed ?? false,
    isMinimized: () => state.minimized ?? false,
    restore: () => calls.push('restore'),
    show: () => calls.push('show'),
    focus: () => calls.push('focus'),
  };
  return { window, calls };
}

function fakeApp(lock: boolean) {
  const listeners: Parameters<InstanceApp['on']>[1][] = [];
  const handed: unknown[] = [];
  const app: InstanceApp = {
    requestSingleInstanceLock: (data) => {
      handed.push(data);
      return lock;
    },
    on: (_event, listener) => listeners.push(listener),
  };
  return { app, listeners, handed };
}

describe('raise', () => {
  it('shows and focuses the window', () => {
    const { window, calls } = fakeWindow();
    raise(window);
    expect(calls).toEqual(['show', 'focus']);
  });

  it('restores a minimized one first', () => {
    const { window, calls } = fakeWindow({ minimized: true });
    raise(window);
    expect(calls).toEqual(['restore', 'show', 'focus']);
  });

  it('leaves a destroyed window, or none, alone', () => {
    const { window, calls } = fakeWindow({ destroyed: true });
    raise(window);
    raise(undefined);
    expect(calls).toEqual([]);
  });
});

describe('holdSingleInstance', () => {
  const none = { window: () => undefined, open: null, heard: () => {} };

  it('brings the running window forward on a second start', () => {
    const { app, listeners, handed } = fakeApp(true);
    const { window, calls } = fakeWindow();
    const heard = vi.fn();
    expect(holdSingleInstance(app, { ...none, window: () => window, heard })).toBe(true);
    expect(handed).toEqual([{}]);
    // What it was started with is on its command line too, which nobody reads
    listeners[0]?.({}, ['app', '/a/b.imageprep'], '/a', {});
    listeners[0]?.({}, [], '/', null);
    listeners[0]?.({}, [], '/', { __proto__: { open: '/a/b.imageprep' } });
    expect(calls).toEqual(['show', 'focus', 'show', 'focus', 'show', 'focus']);
    expect(heard).not.toHaveBeenCalled();
  });

  it('hears of the file another start was given, whatever it is', () => {
    const { app, listeners } = fakeApp(true);
    const heard = vi.fn();
    holdSingleInstance(app, { ...none, heard });
    listeners[0]?.({}, [], '/', { open: '/a/b.imageprep' });
    listeners[0]?.({}, [], '/', { open: 5 });
    expect(heard.mock.calls).toEqual([['/a/b.imageprep'], [5]]);
  });

  it('says to end when another copy holds the lock, hands it the file, and listens for nothing', () => {
    const { app, listeners, handed } = fakeApp(false);
    expect(holdSingleInstance(app, { ...none, open: '/a/b.imageprep' })).toBe(false);
    expect(handed).toEqual([{ open: '/a/b.imageprep' }]);
    expect(listeners).toEqual([]);
  });
});

describe('a hidden window', () => {
  it.each([
    [true, []],
    [false, ['show', 'focus']],
  ])('comes back only if it is out of sight (visible: %s)', (visible, expected) => {
    const { window, calls } = fakeWindow();
    revealHidden(Object.assign(window, { isVisible: () => visible }));
    expect(calls).toEqual(expected);
  });

  it('comes back before any of its dialogs asks', async () => {
    const { window, calls } = fakeWindow();
    const dialogs = revealingFirst(Object.assign(window, { isVisible: () => false }), {
      confirm: async (name: string) => {
        calls.push(name);
        return true;
      },
    });
    await expect(dialogs.confirm('asked')).resolves.toBe(true);
    expect(calls).toEqual(['show', 'focus', 'asked']);
  });
});
