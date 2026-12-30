// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, afterEach } from 'vitest';

afterEach(() => {
  vi.resetModules();
  vi.doUnmock('@/theme/platform');
  delete window.imageprepShell;
});

describe('windowFrame', () => {
  it('keeps the top row clear of the window buttons by the variables the shell sets', async () => {
    const { clearOfWindowButtons } = await import('../windowFrame');
    expect(clearOfWindowButtons(12)).toBe(
      'calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw) + 12px)',
    );
  });

  it.each([
    ['macos', true, true],
    ['macos', false, false],
    ['windows', true, false],
  ] as const)('on %s with a shell %s has traffic lights: %s', async (platform, shell, lights) => {
    vi.doMock('@/theme/platform', () => ({ detectPlatform: () => platform }));
    if (shell) window.imageprepShell = { importImages: vi.fn() } as never;
    const { hasTrafficLights } = await import('../windowFrame');
    expect(hasTrafficLights()).toBe(lights);
  });
});
