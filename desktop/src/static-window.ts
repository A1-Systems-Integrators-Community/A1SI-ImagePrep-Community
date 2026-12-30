// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * A small window with a static page of our own (the Terms, the profiles). Electron glue. Why it is safe without a
 * preload or any IPC: the page has no script (its CSP), its buttons are links and forms, and main reads the address they
 * ask for and cancels every navigation. The window has its own in-memory session, which refuses every request except the
 * `data:` page and every permission.
 */
import { BrowserWindow, session } from 'electron';

export interface StaticWindowOptions {
  /** Names the in-memory session. */
  partition: string;
  title: string;
  width: number;
  height: number;
  icon?: string;
  /** Behind the page until it is drawn; white without one. */
  background?: string;
  html: string;
  /** The address a link or form asks for; it goes nowhere. */
  onNavigate(url: string): void;
  onClosed(): void;
}

export interface StaticWindow {
  window: BrowserWindow;
  /** Puts another page in it. */
  show(html: string): void;
  close(): void;
}

export function showStatic(options: StaticWindowOptions): StaticWindow {
  const ses = session.fromPartition(options.partition);
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.webRequest.onBeforeRequest((details, callback) =>
    callback({ cancel: !details.url.startsWith('data:') }),
  );

  const window = new BrowserWindow({
    width: options.width,
    height: options.height,
    minWidth: 480,
    minHeight: 400,
    title: options.title,
    ...(options.icon ? { icon: options.icon } : {}),
    ...(options.background ? { backgroundColor: options.background } : {}),
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    webPreferences: {
      session: ses,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      spellcheck: false,
      devTools: false,
    },
  });
  const contents = window.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-attach-webview', (event) => event.preventDefault());
  // On each event: `will-frame-navigate` comes first, and once it is cancelled the others don't
  const hold = (event: { preventDefault(): void; url: string }) => {
    event.preventDefault();
    options.onNavigate(event.url);
  };
  contents.on('will-navigate', hold);
  contents.on('will-frame-navigate', hold);
  contents.on('will-redirect', hold);
  window.on('closed', () => options.onClosed());

  const show = (html: string) => {
    if (window.isDestroyed()) return;
    window
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
      .catch((error: { code?: string }) => {
        // Closed, or another page took its place, while it loaded
        if (window.isDestroyed() || error.code === 'ERR_ABORTED') return;
        // Its message holds the page, names and all
        console.error(`could not show ${options.title}: ${error.code ?? 'failed'}`);
        window.destroy();
      });
  };
  show(options.html);
  return {
    window,
    show,
    close: () => {
      if (!window.isDestroyed()) window.destroy();
    },
  };
}
