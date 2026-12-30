// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { useTheme } from '@mui/material';
import type { ColorScheme } from '@/store/app';

let mockColorScheme: ColorScheme = 'light';
let mockPrefersDark = false;
let mockAccent: string | null = null;
const mockSetTheme = vi.fn().mockResolvedValue(undefined);

vi.mock('@/theme', async () => {
  const actual = await vi.importActual<typeof import('@/theme')>('@/theme');
  return {
    ...actual,
    detectPlatform: () => 'macos' as const,
    readSystemAccent: () => mockAccent,
  };
});

vi.mock('@/store/app', () => ({
  useAppStore: (selector: (s: { colorScheme: ColorScheme }) => unknown) =>
    selector({ colorScheme: mockColorScheme }),
}));

vi.mock('@mui/material', async () => {
  const actual = await vi.importActual<typeof import('@mui/material')>('@mui/material');
  return {
    ...actual,
    useMediaQuery: () => mockPrefersDark,
  };
});

import ThemeWrapper from '../ThemeWrapper';
import type { ImageprepShell } from '@/utils/desktopShell';
import { settle } from '@/__tests__/settle';

describe('ThemeWrapper', () => {
  beforeEach(() => {
    mockColorScheme = 'light';
    mockPrefersDark = false;
    mockAccent = null;
    mockSetTheme.mockClear();
  });

  function Probe() {
    const { palette } = useTheme();
    return <span data-testid="probe">{`${palette.mode} ${palette.primary.main}`}</span>;
  }

  it.each([
    ['light', true, 'light'],
    ['dark', false, 'dark'],
    ['system', true, 'dark'],
    ['system', false, 'light'],
  ] as const)('%s with the OS dark=%s is %s', (scheme, dark, mode) => {
    mockColorScheme = scheme;
    mockPrefersDark = dark;
    render(
      <ThemeWrapper>
        <Probe />
      </ThemeWrapper>,
    );
    expect(screen.getByTestId('probe').textContent).toMatch(new RegExp(`^${mode} `));
  });

  it('takes the OS accent, and reads it again when the window gets focus', () => {
    mockAccent = '#A550A7';
    render(
      <ThemeWrapper>
        <Probe />
      </ThemeWrapper>,
    );
    expect(screen.getByTestId('probe')).toHaveTextContent('light #A550A7');
    mockAccent = '#8E44AD';
    expect(screen.getByTestId('probe')).toHaveTextContent('light #A550A7');
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(screen.getByTestId('probe')).toHaveTextContent('light #8E44AD');
  });

  it('reads the accent again when the OS colour scheme changes', () => {
    mockColorScheme = 'system';
    mockAccent = '#A550A7';
    const ui = (
      <ThemeWrapper>
        <Probe />
      </ThemeWrapper>
    );
    const { rerender } = render(ui);
    mockAccent = '#8E44AD';
    mockPrefersDark = true;
    rerender(
      <ThemeWrapper>
        <Probe />
      </ThemeWrapper>,
    );
    expect(screen.getByTestId('probe')).toHaveTextContent('dark #8E44AD');
  });

  it('renders its children', () => {
    render(
      <ThemeWrapper>
        <span data-testid="child">hi</span>
      </ThemeWrapper>,
    );
    expect(screen.getByTestId('child')).toBeInTheDocument();
  });

  it('renders with the light theme when colorScheme="light"', () => {
    mockColorScheme = 'light';
    render(
      <ThemeWrapper>
        <span>x</span>
      </ThemeWrapper>,
    );
    // CssBaseline + ThemeProvider mount without error.
    expect(screen.getByText('x')).toBeInTheDocument();
  });

  it('renders with the dark theme when colorScheme="dark"', () => {
    mockColorScheme = 'dark';
    render(
      <ThemeWrapper>
        <span>x</span>
      </ThemeWrapper>,
    );
    expect(screen.getByText('x')).toBeInTheDocument();
  });

  it('respects system preference (dark) when colorScheme="system"', () => {
    mockColorScheme = 'system';
    mockPrefersDark = true;
    render(
      <ThemeWrapper>
        <span>x</span>
      </ThemeWrapper>,
    );
    expect(screen.getByText('x')).toBeInTheDocument();
  });

  it('respects system preference (light) when colorScheme="system"', () => {
    mockColorScheme = 'system';
    mockPrefersDark = false;
    render(
      <ThemeWrapper>
        <span>x</span>
      </ThemeWrapper>,
    );
    expect(screen.getByText('x')).toBeInTheDocument();
  });

  describe('the desktop shell', () => {
    afterEach(() => {
      delete window.imageprepShell;
    });

    it('is told the appearance chosen, so its window buttons and menus follow it', () => {
      window.imageprepShell = {
        importImages: vi.fn(),
        setTheme: mockSetTheme,
      } as unknown as ImageprepShell;
      mockColorScheme = 'dark';
      render(
        <ThemeWrapper>
          <Probe />
        </ThemeWrapper>,
      );
      expect(mockSetTheme).toHaveBeenCalledWith('dark');
    });

    describe('the accent', () => {
      const withShell = (getAccent: () => Promise<string | null>) => {
        window.imageprepShell = {
          importImages: vi.fn(),
          setTheme: mockSetTheme,
          getAccent,
        } as unknown as ImageprepShell;
      };
      const renderProbe = async () => {
        render(
          <ThemeWrapper>
            <Probe />
          </ThemeWrapper>,
        );
        await settle();
      };

      it('is the OS accent the shell reads, since Chromium in Electron cannot', async () => {
        withShell(() => Promise.resolve('#e81123'));
        await renderProbe();
        expect(screen.getByTestId('probe')).toHaveTextContent('light #E81123');
      });

      it('holds its children until the shell has answered, so the app never paints in two blues', async () => {
        let answer: (value: string | null) => void = () => {};
        withShell(() => new Promise((resolve) => (answer = resolve)));
        render(
          <ThemeWrapper>
            <Probe />
          </ThemeWrapper>,
        );
        expect(screen.queryByTestId('probe')).toBeNull();
        await act(async () => answer('#e81123'));
        expect(screen.getByTestId('probe')).toHaveTextContent('light #E81123');
      });

      it('shows the app with the default if the shell never answers', async () => {
        vi.useFakeTimers();
        try {
          withShell(() => new Promise(() => {}));
          render(
            <ThemeWrapper>
              <Probe />
            </ThemeWrapper>,
          );
          expect(screen.queryByTestId('probe')).toBeNull();
          await act(async () => {
            await vi.advanceTimersByTimeAsync(2100);
          });
          expect(screen.getByTestId('probe')).toHaveTextContent('light #0071ED');
        } finally {
          vi.useRealTimers();
        }
      });

      it('shows the app at once when the shell fails, with the default', async () => {
        withShell(() => Promise.reject(new Error('gone')));
        await renderProbe();
        expect(screen.getByTestId('probe')).toBeInTheDocument();
      });

      it('is asked for again when the window gets focus', async () => {
        const getAccent = vi.fn().mockResolvedValueOnce('#e81123').mockResolvedValueOnce('#107c10');
        withShell(getAccent);
        await renderProbe();
        act(() => {
          window.dispatchEvent(new Event('focus'));
        });
        await settle();
        expect(getAccent).toHaveBeenCalledTimes(2);
        expect(screen.getByTestId('probe')).toHaveTextContent('light #107C10');
      });

      it('is the platform default where the OS has none', async () => {
        withShell(() => Promise.resolve(null));
        await renderProbe();
        expect(screen.getByTestId('probe')).toHaveTextContent('light #0071ED');
      });

      it('is the default for anything but an opaque #rrggbb: the page paints with what it is given', async () => {
        for (const bad of ['red', '#fff', '#e81123ff', 'url(x)', '#e81123; x']) {
          withShell(() => Promise.resolve(bad));
          const view = render(
            <ThemeWrapper>
              <Probe />
            </ThemeWrapper>,
          );
          await settle();
          expect(screen.getByTestId('probe'), bad).toHaveTextContent('light #0071ED');
          view.unmount();
        }
      });

      it('is the default when the shell fails to answer', async () => {
        withShell(() => Promise.reject(new Error('gone')));
        await renderProbe();
        expect(screen.getByTestId('probe')).toHaveTextContent('light #0071ED');
      });

      it('does not ask the shell when the page can read the accent itself', async () => {
        mockAccent = '#A550A7';
        const getAccent = vi.fn().mockResolvedValue('#e81123');
        withShell(getAccent);
        await renderProbe();
        expect(getAccent).not.toHaveBeenCalled();
        expect(screen.getByTestId('probe')).toHaveTextContent('light #A550A7');
      });
    });

    it('is not needed in a browser', () => {
      render(
        <ThemeWrapper>
          <Probe />
        </ThemeWrapper>,
      );
      expect(mockSetTheme).not.toHaveBeenCalled();
    });
  });
});
