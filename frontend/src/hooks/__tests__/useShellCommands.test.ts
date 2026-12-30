// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useShellCommands } from '../useShellCommands';
import type { ImageprepShell, ShellCommand } from '@/utils/desktopShell';

describe('useShellCommands', () => {
  afterEach(() => {
    delete window.imageprepShell;
  });

  it('does nothing in a browser', () => {
    const handler = vi.fn();
    renderHook(() => useShellCommands(handler));
    expect(handler).not.toHaveBeenCalled();
  });

  it('subscribes once, hands each command to the latest handler, and stops with the caller', () => {
    let hear: (command: ShellCommand) => void = () => {};
    const stop = vi.fn();
    const onCommand = vi.fn((listener: (command: ShellCommand) => void) => {
      hear = listener;
      return stop;
    });
    window.imageprepShell = { importImages: vi.fn(), onCommand } as unknown as ImageprepShell;
    const first = vi.fn();
    const second = vi.fn();
    const { rerender, unmount } = renderHook(({ handler }) => useShellCommands(handler), {
      initialProps: { handler: first },
    });
    rerender({ handler: second });
    hear('settings');

    expect(onCommand).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith('settings');
    unmount();
    expect(stop).toHaveBeenCalledOnce();
  });
});
