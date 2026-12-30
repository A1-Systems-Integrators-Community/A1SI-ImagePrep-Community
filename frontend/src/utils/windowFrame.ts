// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { detectPlatform } from '@/theme/platform';
import { getShell } from '@/utils/desktopShell';

/**
 * The desktop window has no system title bar (the shell hides it): the page's top row is the title
 * bar. It is this high, and the shell draws the Windows and Linux window buttons over its right end.
 */
export const TITLEBAR_HEIGHT = 48;

/** The status bar at the foot of the window (`components/Window/StatusBar`). */
export const STATUSBAR_HEIGHT = 28;

/**
 * Right padding that keeps the top row clear of the window buttons: the width the overlay takes,
 * from the `titlebar-area-*` variables. A browser has none, which leaves `spare`.
 */
export const clearOfWindowButtons = (spare: number): string =>
  `calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw) + ${spare}px)`;

/** The macOS app draws its close, minimize and zoom buttons over the sidebar's top left corner. */
export const hasTrafficLights = (): boolean => getShell() !== null && detectPlatform() === 'macos';

/**
 * The page toolbar's real height, which grows when its actions wrap in a narrow window: `PageHeader` keeps this CSS
 * variable current so what is pinned under it (the inspector, the list's scroller) clears it.
 */
export const HEADER_HEIGHT_VAR = '--page-header-height';
export const belowHeader = (extra: number): string =>
  `calc(100vh - var(${HEADER_HEIGHT_VAR}, ${TITLEBAR_HEIGHT}px) - ${extra}px)`;
