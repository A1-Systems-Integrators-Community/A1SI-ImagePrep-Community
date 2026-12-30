// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The window's frame: no system title bar (the page's top row is the title bar), the Windows and
 * Linux window buttons drawn over it in the page's colours, and the three calls the page needs for
 * that (`setTheme`, `accent`, `popupMenu`). Pure: `shell.ts` hands in Electron.
 */
import type { BrowserWindowConstructorOptions, TitleBarOverlayOptions } from 'electron';
import { parseAccent } from './accent';
import type { IpcEventLike } from './bridge/handlers';

/** The height of the page's top row (`frontend/src/utils/windowFrame.ts`). */
export const TITLEBAR_HEIGHT = 48;
/** Below this the sidebar and a page's toolbar no longer fit side by side. */
export const MIN_SIZE = { width: 940, height: 600 } as const;

export type Appearance = 'light' | 'dark' | 'system';
const APPEARANCES: readonly unknown[] = ['light', 'dark', 'system'];
export const isAppearance = (value: unknown): value is Appearance => APPEARANCES.includes(value);

/**
 * The window buttons' colours, the page's own window and text colours (`theme/palettes.ts`). Both are
 * opaque: a see-through one would let page paint hide the close button.
 */
export const OVERLAY_COLORS = {
  win32: {
    light: { color: '#F3F3F3', symbolColor: '#1A1A1A' },
    dark: { color: '#202020', symbolColor: '#FFFFFF' },
  },
  linux: {
    light: { color: '#FAFAFB', symbolColor: '#1F1F23' },
    dark: { color: '#242428', symbolColor: '#FFFFFF' },
  },
} as const;

/** The page's own window colour, behind it until it has drawn: without one a window opens white, in dark mode too. */
export const WINDOW_COLORS = {
  darwin: { light: '#F5F5F7', dark: '#1E1E20' },
  win32: { light: OVERLAY_COLORS.win32.light.color, dark: OVERLAY_COLORS.win32.dark.color },
  linux: { light: OVERLAY_COLORS.linux.light.color, dark: OVERLAY_COLORS.linux.dark.color },
} as const;

/** The two colours of a Windows contrast theme, which the page takes over ours (`frontend/src/theme/systemColors.ts`). */
export interface Contrast {
  color: string;
  symbolColor: string;
}

export function windowColor(
  platform: NodeJS.Platform,
  dark: boolean,
  contrast: Contrast | null = null,
): string {
  const colors = WINDOW_COLORS[platform === 'darwin' || platform === 'win32' ? platform : 'linux'];
  return contrast?.color ?? colors[dark ? 'dark' : 'light'];
}

export function overlay(
  platform: NodeJS.Platform,
  dark: boolean,
  contrast: Contrast | null = null,
): TitleBarOverlayOptions {
  const colors = OVERLAY_COLORS[platform === 'win32' ? 'win32' : 'linux'];
  // One pixel short, so the page's line under the top row runs on under the buttons.
  return { ...(contrast ?? colors[dark ? 'dark' : 'light']), height: TITLEBAR_HEIGHT - 1 };
}

export function frameOptions(
  platform: NodeJS.Platform,
  dark: boolean,
  contrast: Contrast | null = null,
): BrowserWindowConstructorOptions {
  const size = {
    minWidth: MIN_SIZE.width,
    minHeight: MIN_SIZE.height,
    backgroundColor: windowColor(platform, dark, contrast),
  };
  return platform === 'darwin'
    ? { ...size, titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 16 } }
    : { ...size, titleBarStyle: 'hidden', titleBarOverlay: overlay(platform, dark, contrast) };
}

export interface FrameDeps {
  /** The bridge's own check: the app's main frame, in the app's window. */
  fromApp: (event: IpcEventLike) => boolean;
  setThemeSource: (appearance: Appearance) => void;
  /** The application menu at the pointer; `closed` is called when it goes. */
  popup: (closed: () => void) => void;
  focused: () => boolean;
  /** What the OS says its accent is (`systemPreferences.getAccentColor()`): empty where there is none. */
  readAccent: () => string;
}

export function createFrameHandlers(deps: FrameDeps) {
  let open = false;
  return {
    setTheme(event: IpcEventLike, appearance: unknown): void {
      if (!deps.fromApp(event)) return;
      if (isAppearance(appearance)) deps.setThemeSource(appearance);
    },
    /** The OS accent as `#rrggbb`, or null where the OS has none (Linux) or says something else. */
    accent(event: IpcEventLike): string | null {
      if (!deps.fromApp(event)) return null;
      try {
        return parseAccent(deps.readAccent());
      } catch {
        return null;
      }
    },
    /**
     * The menu bar goes with the title bar on Windows and Linux, so the page has a button for the
     * menu. One at a time, and only over the focused window: a page script can't keep it in front.
     */
    popupMenu(event: IpcEventLike): void {
      if (!deps.fromApp(event) || open || !deps.focused()) return;
      open = true;
      deps.popup(() => {
        open = false;
      });
    },
  };
}
