// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ThemeProvider, CssBaseline, useMediaQuery } from '@mui/material';
import { useAppStore } from '@/store/app';
import { getShell } from '@/utils/desktopShell';
import { createPlatformTheme, detectPlatform, readSystemAccent, type Platform } from '@/theme';

/** What the shell says the accent is, only if it is an opaque `#rrggbb`: the page paints with whatever it is given. */
const SHELL_ACCENT = /^#[0-9a-f]{6}$/i;

/**
 * The OS accent colour, or null for the platform's default. Chromium reads it from the OS where it can (a browser);
 * in the desktop app it can't, so the shell reads it and the page asks. An accent change in the OS fires no event, so
 * it is read again when the window gets focus and when the OS colour scheme changes.
 */
function useSystemAccent(platform: Platform, prefersDark: boolean): string | null | undefined {
  // `undefined`: the shell has not answered yet, so the first colour is not guessed (it would show, then change)
  const [accent, setAccent] = useState<string | null | undefined>(() => {
    const own = readSystemAccent(platform);
    return own === null && getShell()?.getAccent ? undefined : own;
  });
  useEffect(() => {
    let cancelled = false;
    const read = () => {
      const own = readSystemAccent(platform);
      const ask = getShell()?.getAccent;
      if (own !== null || !ask) {
        setAccent(own);
        return;
      }
      ask()
        .then((fromShell) => {
          if (!cancelled)
            setAccent(
              typeof fromShell === 'string' && SHELL_ACCENT.test(fromShell) ? fromShell : null,
            );
        })
        .catch(() => {
          if (!cancelled) setAccent(null);
        });
    };
    read();
    // A shell that never answers must not leave the window empty
    const patience = setTimeout(() => setAccent((now) => (now === undefined ? null : now)), 2000);
    window.addEventListener('focus', read);
    return () => {
      cancelled = true;
      clearTimeout(patience);
      window.removeEventListener('focus', read);
    };
  }, [platform, prefersDark]);
  return accent;
}

export default function ThemeWrapper({ children }: { children: ReactNode }) {
  const colorScheme = useAppStore((s) => s.colorScheme);
  const prefersDark = useMediaQuery('(prefers-color-scheme: dark)');
  const [platform] = useState(() => detectPlatform());
  const asked = useSystemAccent(platform, prefersDark);
  const accent = asked ?? null;
  const mode = colorScheme === 'system' ? (prefersDark ? 'dark' : 'light') : colorScheme;

  // The window buttons and native menus are the shell's: they follow the appearance chosen here,
  // on the sign-in screens too.
  useEffect(() => {
    void getShell()?.setTheme?.(colorScheme);
  }, [colorScheme]);

  const theme = useMemo(
    () => createPlatformTheme(platform, mode === 'dark' ? 'dark' : 'light', accent),
    [platform, mode, accent],
  );

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      {/* Held for the instant the shell takes to say what the accent is, so the app never paints in one blue and
          then another */}
      {asked === undefined ? null : children}
    </ThemeProvider>
  );
}
