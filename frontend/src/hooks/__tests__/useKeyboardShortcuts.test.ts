// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useKeyboardShortcuts } from '../useKeyboardShortcuts';

describe('useKeyboardShortcuts', () => {
  const fire = (key: string, opts: Partial<KeyboardEventInit> = {}) => {
    const event = new KeyboardEvent('keydown', {
      key,
      bubbles: true,
      cancelable: true,
      ...opts,
    });
    document.dispatchEvent(event);
    return event;
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls action on matching key', () => {
    const action = vi.fn();
    renderHook(() => useKeyboardShortcuts([{ shortcut: { key: 'Escape' }, action }]));

    fire('Escape');
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('does not call action on non-matching key', () => {
    const action = vi.fn();
    renderHook(() => useKeyboardShortcuts([{ shortcut: { key: 'Escape' }, action }]));

    fire('Enter');
    expect(action).not.toHaveBeenCalled();
  });

  it('matches ctrl modifier', () => {
    const action = vi.fn();
    renderHook(() => useKeyboardShortcuts([{ shortcut: { key: 'a', ctrl: true }, action }]));

    // Without ctrl - should not fire
    fire('a');
    expect(action).not.toHaveBeenCalled();

    // With ctrl - should fire
    fire('a', { ctrlKey: true });
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('matches meta modifier (Mac Cmd)', () => {
    const action = vi.fn();
    renderHook(() => useKeyboardShortcuts([{ shortcut: { key: 'a', meta: true }, action }]));

    fire('a', { metaKey: true });
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('does not fire when extra modifiers are pressed', () => {
    const action = vi.fn();
    renderHook(() => useKeyboardShortcuts([{ shortcut: { key: 'a' }, action }]));

    // Ctrl+A should NOT match plain 'a'
    fire('a', { ctrlKey: true });
    expect(action).not.toHaveBeenCalled();
  });

  it('ignores input when ignoreInInput is true (default)', () => {
    const action = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts([{ shortcut: { key: 'Escape' }, action, ignoreInInput: true }]),
    );

    // Simulate input being focused
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();

    fire('Escape');
    expect(action).not.toHaveBeenCalled();

    document.body.removeChild(input);
  });

  it.each(['checkbox', 'radio'])('still fires while a %s has focus', (type) => {
    const action = vi.fn();
    renderHook(() => useKeyboardShortcuts([{ shortcut: { key: 'Delete' }, action }]));
    const box = document.createElement('input');
    box.type = type;
    document.body.appendChild(box);
    box.focus();

    fire('Delete');
    expect(action).toHaveBeenCalledOnce();

    document.body.removeChild(box);
  });

  it('fires when ignoreInInput is false even with input focused', () => {
    const action = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts([{ shortcut: { key: 'Escape' }, action, ignoreInInput: false }]),
    );

    const input = document.createElement('input');
    document.body.appendChild(input);
    input.focus();

    fire('Escape');
    expect(action).toHaveBeenCalledTimes(1);

    document.body.removeChild(input);
  });

  it('handles multiple shortcuts', () => {
    const escAction = vi.fn();
    const delAction = vi.fn();
    renderHook(() =>
      useKeyboardShortcuts([
        { shortcut: { key: 'Escape' }, action: escAction },
        { shortcut: { key: 'Delete' }, action: delAction },
      ]),
    );

    fire('Escape');
    expect(escAction).toHaveBeenCalledTimes(1);
    expect(delAction).not.toHaveBeenCalled();

    fire('Delete');
    expect(delAction).toHaveBeenCalledTimes(1);
  });

  it('cleans up event listener on unmount', () => {
    const action = vi.fn();
    const { unmount } = renderHook(() =>
      useKeyboardShortcuts([{ shortcut: { key: 'Escape' }, action }]),
    );

    unmount();

    fire('Escape');
    expect(action).not.toHaveBeenCalled();
  });

  it('prevents default on matched shortcuts', () => {
    const action = vi.fn();
    renderHook(() => useKeyboardShortcuts([{ shortcut: { key: 'a', ctrl: true }, action }]));

    const spy = vi.spyOn(Event.prototype, 'preventDefault');
    fire('a', { ctrlKey: true });
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});
