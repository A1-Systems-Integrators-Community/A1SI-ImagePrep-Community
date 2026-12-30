// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** The app's name, About text, icon files and menu: pure, so the shape is unit tested (Electron applies them in main.ts). */
import path from 'node:path';
import type { AboutPanelOptionsOptions, MenuItemConstructorOptions } from 'electron';
import type { Command } from './commands';
import { identity } from './identity.generated';
import type { ShellModule } from './modules';

/** The app's whole name (`build/identity.json`): for a title. A sentence says "ImagePrep". */
export const APP_NAME = identity.name;
/** electron-builder's `appId`. Windows groups the app's windows, its shortcut and its notices by it. */
export const APP_ID = identity.appId;
/** A checkout's data under `.dev/`: of the app's name, for the key that seals its secrets is the system's by that name. */
export const DEV_DATA_FOLDER = `${identity.linuxName}-data`;
export const COPYRIGHT = 'Copyright (c) 2025-2026 A1 Systems Integrators LLC';

/**
 * The icon files the shell loads at run time. In a package, `extraResources` puts `icons/png/{16,32,48,64,512}` in
 * `<resources>/icons/`; from a checkout they are in `desktop/build.generated/icons/png/` (`tools/modules.mjs`). (The installers' `.icns` and `.ico`
 * are read by electron-builder, never by the app.)
 */
export function iconDirectory(packaged: boolean, resources: string, repo: string): string {
  return packaged
    ? path.join(resources, 'icons')
    : path.join(repo, 'desktop', 'build.generated', 'icons', 'png');
}

export function iconFile(directory: string, size: 16 | 32 | 48 | 64 | 512): string {
  return path.join(directory, `${size}x${size}.png`);
}

/**
 * macOS's menu bar icon: black and see-through, for the system to color with the bar (the `Template` in its name says
 * so, and the `@2x` file beside it is found by itself). A package has it among its other icons.
 */
export function trayTemplateFile(packaged: boolean, resources: string, repo: string): string {
  const folder = packaged
    ? path.join(resources, 'icons')
    : path.join(repo, 'desktop', 'build.generated', 'icons', 'tray');
  return path.join(folder, 'trayTemplate.png');
}

/** The tray's two items. */
export function trayMenu(actions: { open(): void; quit(): void }): MenuItemConstructorOptions[] {
  return [
    { label: `Open ${APP_NAME}`, click: () => actions.open() },
    { label: 'Quit', click: () => actions.quit() },
  ];
}

/** The Dock icon of a checkout's macOS dev app (a package has its `.icns`). */
export function dockIconFile(repo: string): string {
  return path.join(repo, 'desktop', 'build.generated', 'icons', 'dock.png');
}

export function aboutOptions(
  version: string,
  directory: string,
  platform: NodeJS.Platform = process.platform,
): AboutPanelOptionsOptions {
  return {
    applicationName: APP_NAME,
    applicationVersion: version,
    copyright: COPYRIGHT,
    // Windows shows 48 px best, Linux scales to 64; macOS uses the app's own icon and ignores this.
    iconPath: iconFile(directory, platform === 'win32' ? 48 : 64),
    credits: 'A1 Systems Integrators LLC',
    authors: ['A1 Systems Integrators LLC'],
  };
}

export interface MenuOptions {
  platform: NodeJS.Platform;
  /** Reload and Developer Tools only exist in a checkout. */
  packaged: boolean;
  onAbout: () => void;
  /** A command for the app's page (`commands.ts`); a locked app ignores it. */
  onCommand: (command: string) => void;
  /** Main's own, so it works behind the lock too. */
  onSwitchProfile: () => void;
  /** The open profile's name, once there is more than one. */
  profile?: string;
  /** Pages a module adds (`modules.ts`). */
  views?: ShellModule['views'];
}

/**
 * macOS: the app menu, File, Edit, View, Window, Help (the system's own search of the menus, and nothing else yet).
 * Windows and Linux: File, Edit, View, Help. The app's own commands
 * live here; no web links of any kind, and no legal item (the license is the installer's). Replacing or restoring the
 * library has no shortcut key on purpose.
 */
export function menuTemplate({
  platform,
  packaged,
  onAbout,
  onCommand,
  onSwitchProfile,
  profile,
  views = [],
}: MenuOptions): MenuItemConstructorOptions[] {
  const mac = platform === 'darwin';
  const item = <Name extends string = Command>(
    label: string,
    command: Name,
    accelerator?: string,
  ): MenuItemConstructorOptions => ({
    label,
    ...(accelerator ? { accelerator } : {}),
    // A constant name: nothing from the click goes to the page.
    click: () => onCommand(command),
  });
  const separator: MenuItemConstructorOptions = { type: 'separator' };
  const settings = item(mac ? 'Settings…' : 'Settings', 'settings', 'CmdOrCtrl+,');
  const file: MenuItemConstructorOptions = {
    label: 'File',
    submenu: [
      item('Import Images…', 'import-images', 'CmdOrCtrl+I'),
      item('Import Folder…', 'import-folder'),
      item('New Batch', 'new-batch', 'CmdOrCtrl+N'),
      item('New Folder', 'new-folder', 'CmdOrCtrl+Shift+N'),
      separator,
      item('Export Library…', 'export-library'),
      item('Import Library…', 'import-library'),
      item('Restore a Backup…', 'restore-backup'),
      separator,
      item('Lock', 'lock', 'CmdOrCtrl+L'),
      {
        // `&` marks a menu's shortcut key on Windows and Linux
        label: profile ? `Switch Profile (${profile.replaceAll('&', '&&')})…` : 'Switch Profile…',
        click: onSwitchProfile,
      },
      ...(mac
        ? []
        : ([
            settings,
            separator,
            { role: 'quit', label: platform === 'win32' ? 'Exit' : 'Quit' },
          ] as MenuItemConstructorOptions[])),
    ],
  };
  const edit: MenuItemConstructorOptions = {
    label: 'Edit',
    submenu: [
      { role: 'undo' },
      { role: 'redo' },
      separator,
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'selectAll' },
    ],
  };
  const view: MenuItemConstructorOptions = {
    label: 'View',
    submenu: [
      // Numbered in the order they stand
      item('Images', 'go-images', 'CmdOrCtrl+1'),
      ...views.map(({ label, command }, index) => item(label, command, `CmdOrCtrl+${index + 2}`)),
      item('Batches', 'go-batches', `CmdOrCtrl+${views.length + 2}`),
      separator,
      item('Show or Hide Sidebar', 'toggle-sidebar', 'CmdOrCtrl+B'),
      separator,
      { role: 'resetZoom' },
      { role: 'zoomIn' },
      { role: 'zoomOut' },
      { role: 'togglefullscreen' },
      ...(packaged
        ? []
        : ([
            separator,
            { role: 'reload' },
            { role: 'forceReload' },
            { role: 'toggleDevTools' },
          ] as MenuItemConstructorOptions[])),
    ],
  };
  if (mac) {
    return [
      {
        label: APP_NAME,
        submenu: [
          { label: `About ${APP_NAME}`, click: onAbout },
          separator,
          settings,
          separator,
          { role: 'services' },
          separator,
          { role: 'hide', label: `Hide ${APP_NAME}` },
          { role: 'hideOthers' },
          { role: 'unhide' },
          separator,
          { role: 'quit', label: `Quit ${APP_NAME}` },
        ],
      },
      file,
      edit,
      view,
      {
        label: 'Window',
        // The role is what has macOS list the open windows here, and its own window commands
        role: 'window',
        submenu: [
          { role: 'minimize' },
          { role: 'zoom' },
          { role: 'close' },
          separator,
          { role: 'front' },
        ],
      },
      { label: 'Help', role: 'help', submenu: [] },
    ];
  }
  return [
    file,
    edit,
    view,
    { label: 'Help', submenu: [{ label: `About ${APP_NAME}`, click: onAbout }] },
  ];
}
