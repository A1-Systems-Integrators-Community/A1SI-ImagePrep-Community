// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** The app's name, About text, icon files and menu. */
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { MenuItemConstructorOptions } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import builder from '../../electron-builder.json';
import pkg from '../../package.json';
import {
  aboutOptions,
  APP_NAME,
  COPYRIGHT,
  dockIconFile,
  iconDirectory,
  iconFile,
  menuTemplate,
  trayMenu,
  trayTemplateFile,
} from '../../src/branding';
import { COMMANDS } from '../../src/commands';

const desktop = path.resolve(__dirname, '../..');

function labels(template: MenuItemConstructorOptions[]): string[] {
  return template.map((item) => String(item.label));
}
function submenu(
  template: MenuItemConstructorOptions[],
  label: string,
): MenuItemConstructorOptions[] {
  return template.find((item) => item.label === label)?.submenu as MenuItemConstructorOptions[];
}
const roles = (items: MenuItemConstructorOptions[]) =>
  items.map((i) => i.role ?? i.type ?? i.label);

describe('names', () => {
  it('are the product name everywhere', () => {
    expect(APP_NAME).toBe('A1SI ImagePrep');
    expect(pkg.productName).toBe(APP_NAME);
    expect(builder.productName).toBe(APP_NAME);
    expect(builder.copyright).toBe(COPYRIGHT);
    expect(builder.nsis.shortcutName).toBe(APP_NAME);
    expect(builder.linux.desktop.entry.Name).toBe(APP_NAME);
  });
});

describe('icons', () => {
  it('are found beside a package and in a checkout', () => {
    expect(iconDirectory(true, '/r', '/repo')).toBe(path.join('/r', 'icons'));
    expect(iconDirectory(false, '/r', '/repo')).toBe(
      path.join('/repo', 'desktop', 'build.generated', 'icons', 'png'),
    );
    expect(iconFile('/r/icons', 512)).toBe(path.join('/r/icons', '512x512.png'));
    expect(dockIconFile('/repo')).toBe(
      path.join('/repo', 'desktop', 'build.generated', 'icons', 'dock.png'),
    );
  });

  it('exist where the builder and the shell read them, and are small', () => {
    for (const rel of [
      builder.mac.icon,
      builder.dmg.icon,
      builder.win.icon,
      builder.nsis.installerIcon,
      builder.nsis.uninstallerIcon,
      builder.nsis.installerHeaderIcon,
      'build.generated/icons/dock.png',
      ...[16, 32, 48, 64, 128, 256, 512, 1024].map(
        (s) => `build.generated/icons/png/${s}x${s}.png`,
      ),
    ]) {
      const size = statSync(path.join(desktop, rel)).size;
      expect(size, rel).toBeGreaterThan(300);
      expect(size, rel).toBeLessThan(450_000);
    }
    expect(statSync(path.join(desktop, builder.linux.icon)).isDirectory()).toBe(true);
    // the shell's run-time files are shipped
    const shipped = builder.extraResources.find((r) => r.to === 'icons');
    expect(shipped?.filter).toEqual([
      '16x16.png',
      '32x32.png',
      '48x48.png',
      '64x64.png',
      '512x512.png',
    ]);
  });

  it('give the .ico seven frames and the .icns its magic', () => {
    const ico = readFileSync(path.join(desktop, builder.win.icon));
    expect([ico.readUInt16LE(2), ico.readUInt16LE(4)]).toEqual([1, 7]);
    expect(readFileSync(path.join(desktop, builder.mac.icon)).subarray(0, 4).toString()).toBe(
      'icns',
    );
  });
});

describe('the About panel', () => {
  it('names the app, its version and copyright', () => {
    const win = aboutOptions('1.2.3', '/r/icons', 'win32');
    expect(win).toMatchObject({
      applicationName: APP_NAME,
      applicationVersion: '1.2.3',
      copyright: COPYRIGHT,
    });
    expect(win.iconPath).toBe(path.join('/r/icons', '48x48.png'));
    expect(aboutOptions('1.2.3', '/r/icons', 'linux').iconPath).toBe(
      path.join('/r/icons', '64x64.png'),
    );
  });
});

/** Every item of every submenu. */
const items = (template: MenuItemConstructorOptions[]) =>
  template.flatMap((top) => top.submenu as MenuItemConstructorOptions[]);
/** Chooses an item as Electron would, with its click arguments. */
const choose = (item: MenuItemConstructorOptions) =>
  item.click?.({} as never, undefined, {} as never);

describe('the menu', () => {
  const onAbout = vi.fn();
  const onCommand = vi.fn();
  const onSwitchProfile = vi.fn();
  const build = (platform: NodeJS.Platform, packaged = true, profile?: string) =>
    menuTemplate({ platform, packaged, onAbout, onCommand, onSwitchProfile, profile });
  beforeEach(() => vi.clearAllMocks());

  it('on macOS is the app menu, File, Edit, View, Window and Help, the last two known to the system', () => {
    const t = build('darwin');
    expect(labels(t)).toEqual([APP_NAME, 'File', 'Edit', 'View', 'Window', 'Help']);
    // Which lists the open windows in the one and searches the menus in the other
    expect(t.slice(-2).map((menu) => menu.role)).toEqual(['window', 'help']);
    expect(submenu(t, APP_NAME).map((i) => i.role)).toContain('services');
    const app = submenu(t, APP_NAME);
    expect(app[0].label).toBe(`About ${APP_NAME}`);
    expect(app.find((i) => i.role === 'quit')?.label).toBe(`Quit ${APP_NAME}`);
    expect(app.find((i) => i.role === 'hide')?.label).toBe(`Hide ${APP_NAME}`);
    expect(app.map((i) => i.label)).toContain('Settings…');
    expect(submenu(t, 'File').map((i) => i.label)).not.toContain('Settings…');
    choose(app[0]);
    expect(onAbout).toHaveBeenCalledOnce();
  });

  it('on Windows and Linux is File, Edit, View and Help with About', () => {
    for (const [platform, quit] of [
      ['win32', 'Exit'],
      ['linux', 'Quit'],
    ] as const) {
      const t = build(platform);
      expect(labels(t)).toEqual(['File', 'Edit', 'View', 'Help']);
      expect(submenu(t, 'File').at(-1)).toEqual({ role: 'quit', label: quit });
      expect(submenu(t, 'Help').map((i) => i.label)).toEqual([`About ${APP_NAME}`]);
    }
  });

  it('switches the profile itself, and names the open one once there are more', () => {
    const file = (profile?: string) => submenu(build('win32', true, profile), 'File');
    const item = file().find((i) => i.label === 'Switch Profile…')!;
    choose(item);
    expect(onSwitchProfile).toHaveBeenCalledOnce();
    expect(onCommand).not.toHaveBeenCalled();
    expect(labels(file('Anna & Bo'))).toContain('Switch Profile (Anna && Bo)…');
  });

  it('sends each command from exactly one item, by a constant name', () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      onCommand.mockClear();
      for (const item of items(build(platform))) {
        if (item.click && !item.label?.startsWith('About')) choose(item);
      }
      // `open-library` is main's own word, for a file the system gave the app
      const chosen = COMMANDS.filter((command) => command !== 'open-library');
      expect(onCommand.mock.calls.map((call) => call[0]).sort()).toEqual([...chosen].sort());
      for (const call of onCommand.mock.calls) expect(call).toHaveLength(1);
    }
  });

  it('has the pages of the View menu in order, a module’s after Images, numbered as they stand', () => {
    const view = (views?: { label: string; command: string }[]) =>
      submenu(
        menuTemplate({
          platform: 'darwin',
          packaged: true,
          onAbout,
          onCommand,
          onSwitchProfile,
          views,
        }),
        'View',
      )
        .slice(0, 4)
        .map(({ label, accelerator }) => [label, accelerator]);
    expect(view()).toEqual([
      ['Images', 'CmdOrCtrl+1'],
      ['Batches', 'CmdOrCtrl+2'],
      [undefined, undefined],
      ['Show or Hide Sidebar', 'CmdOrCtrl+B'],
    ]);
    expect(view([{ label: 'Sketches', command: 'go-sketches' }])).toEqual([
      ['Images', 'CmdOrCtrl+1'],
      ['Sketches', 'CmdOrCtrl+2'],
      ['Batches', 'CmdOrCtrl+3'],
      [undefined, undefined],
    ]);
  });

  it('gives no shortcut key to replacing or restoring the library', () => {
    const file = submenu(build('win32'), 'File');
    for (const label of ['Import Library…', 'Restore a Backup…']) {
      expect(file.find((i) => i.label === label)).not.toHaveProperty('accelerator');
    }
    const keys = items(build('win32')).flatMap((i) => (i.accelerator ? [i.accelerator] : []));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('keeps Reload and Developer Tools out of a package', () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      const packaged = roles(submenu(build(platform), 'View'));
      const checkout = roles(submenu(build(platform, false), 'View'));
      expect(packaged).not.toEqual(expect.arrayContaining(['reload']));
      expect(packaged).not.toContain('forceReload');
      expect(packaged).not.toContain('toggleDevTools');
      expect(checkout).toEqual(expect.arrayContaining(['reload', 'forceReload', 'toggleDevTools']));
    }
  });

  it('carries no web link and no legal item', () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      const text = JSON.stringify(build(platform, false));
      expect(text).not.toMatch(/https?:|privacy|terms|openExternal/i);
    }
  });
});

describe('the tray', () => {
  it('has Open and Quit', () => {
    const actions = { open: vi.fn(), quit: vi.fn() };
    const items = trayMenu(actions);
    expect(items.map((item) => item.label)).toEqual(['Open A1SI ImagePrep', 'Quit']);
    for (const item of items) (item.click as () => void)();
    expect(actions.open).toHaveBeenCalledTimes(1);
    expect(actions.quit).toHaveBeenCalledTimes(1);
  });

  it('has macOS’s own icon at both sizes, named so that the system colours it, and packed for macOS', () => {
    const file = trayTemplateFile(false, '', path.resolve(desktop, '..'));
    expect(path.basename(file)).toBe('trayTemplate.png');
    for (const [name, size] of [
      [file, 18],
      [file.replace('.png', '@2x.png'), 36],
    ] as const) {
      expect(readFileSync(name).readUInt32BE(16), name).toBe(size);
    }
    expect(builder.mac.extraResources).toContainEqual({
      from: 'build.generated/icons/tray',
      to: 'icons',
    });
    expect(trayTemplateFile(true, '/r', '/repo')).toBe(
      path.join('/r', 'icons', 'trayTemplate.png'),
    );
  });

  it('finds its icons in a checkout', () => {
    for (const size of [16, 32] as const) {
      expect(existsSync(iconFile(iconDirectory(false, '', path.dirname(desktop)), size))).toBe(
        true,
      );
    }
  });
});

describe('the installers', () => {
  it('show the licence text the Linux first launch does', () => {
    expect(builder.dmg.license).toBe('build.generated/terms.txt');
    expect(builder.nsis.license).toBe('build.generated/terms.txt');
    expect(builder.nsis.oneClick).toBe(false);
    expect(builder.nsis.allowToChangeInstallationDirectory).toBe(true);
    expect(builder.nsis.perMachine).toBe(false);
    for (const to of ['terms.txt', 'terms.json']) {
      expect(builder.extraResources).toContainEqual({ from: `build.generated/${to}`, to });
    }
  });
});
