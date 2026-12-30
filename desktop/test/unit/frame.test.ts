// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** The window frame, the page's two calls for it, and the menu bar's commands. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isFromApp, type IpcEventLike } from '../../src/bridge/handlers';
import {
  COMMAND_CHANNEL,
  COMMANDS,
  sendCommand,
  sendToApp,
  type CommandTarget,
} from '../../src/commands';
import { preloadArguments } from '../../src/modules';
import {
  createFrameHandlers,
  frameOptions,
  MIN_SIZE,
  overlay,
  OVERLAY_COLORS,
  TITLEBAR_HEIGHT,
  type FrameDeps,
  windowColor,
} from '../../src/frame';

const APP = 'app://imageprep';

describe('the frame', () => {
  it('has no system title bar, and a smallest size, on every platform', () => {
    for (const platform of ['darwin', 'win32', 'linux'] as const) {
      const options = frameOptions(platform, false);
      expect(options.titleBarStyle).toBe(platform === 'darwin' ? 'hiddenInset' : 'hidden');
      expect([options.minWidth, options.minHeight]).toEqual([MIN_SIZE.width, MIN_SIZE.height]);
      expect('titleBarOverlay' in options).toBe(platform !== 'darwin');
    }
  });

  it('draws the window buttons opaque, readable and as high as the top row', () => {
    const luminance = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    for (const platform of ['win32', 'linux'] as const) {
      for (const mode of ['light', 'dark'] as const) {
        const { color, symbolColor } = OVERLAY_COLORS[platform][mode];
        expect(color).toMatch(/^#[0-9A-F]{6}$/);
        expect(symbolColor).toMatch(/^#[0-9A-F]{6}$/);
        const [high, low] = [luminance(color), luminance(symbolColor)].sort((a, b) => b - a);
        expect((high + 0.05) / (low + 0.05)).toBeGreaterThan(7);
        expect(overlay(platform, mode === 'dark')).toEqual({
          color,
          symbolColor,
          height: TITLEBAR_HEIGHT - 1,
        });
      }
    }
  });

  it('matches the page: its top row’s height and its window colours', () => {
    const repo = path.resolve(__dirname, '../../..');
    const page = readFileSync(path.join(repo, 'frontend/src/utils/windowFrame.ts'), 'utf8');
    expect(page).toContain(`TITLEBAR_HEIGHT = ${TITLEBAR_HEIGHT};`);
    const palettes = readFileSync(path.join(repo, 'frontend/src/theme/palettes.ts'), 'utf8');
    for (const [platform, block] of [
      ['darwin', 'macos'],
      ['win32', 'windows'],
      ['linux', 'linux'],
    ] as const) {
      const section = palettes.slice(palettes.indexOf(`  ${block}: {`));
      const windows = [...section.matchAll(/window: '(#[0-9A-F]{6})'/g)].map((m) => m[1]);
      expect(windows.slice(0, 2)).toEqual([
        windowColor(platform, false),
        windowColor(platform, true),
      ]);
      expect(frameOptions(platform, true).backgroundColor).toBe(windowColor(platform, true));
      if (platform === 'darwin') continue;
      expect(overlay(platform, true).color).toBe(windowColor(platform, true));
      const texts = [...section.matchAll(/\btext: '(#[0-9A-F]{6})'/g)].map((m) => m[1]);
      expect(texts.slice(0, 2)).toEqual([
        OVERLAY_COLORS[platform].light.symbolColor,
        OVERLAY_COLORS[platform].dark.symbolColor,
      ]);
    }
  });

  it('are the contrast theme’s own when Windows has one on', () => {
    const contrast = { color: '#2d3236', symbolColor: '#ffffff' };
    expect(overlay('win32', false, contrast)).toEqual({ ...contrast, height: 47 });
    expect(frameOptions('win32', false, contrast)).toMatchObject({
      backgroundColor: '#2d3236',
      titleBarOverlay: contrast,
    });
  });
});

describe('the frame’s calls', () => {
  const mainFrame = { url: `${APP}/images` };
  const event: IpcEventLike = { sender: { id: 7, mainFrame }, senderFrame: mainFrame };
  const make = (over: Partial<FrameDeps> = {}) => {
    const deps = {
      fromApp: (e: IpcEventLike) => isFromApp(e, 7, [APP]),
      setThemeSource: vi.fn(),
      popup: vi.fn<FrameDeps['popup']>(),
      focused: () => true,
      readAccent: () => '0078d4ff',
      ...over,
    };
    return { deps, frame: createFrameHandlers(deps) };
  };
  const strangers: IpcEventLike[] = [
    { sender: { id: 8, mainFrame }, senderFrame: mainFrame },
    { sender: { id: 7, mainFrame }, senderFrame: { url: `${APP}/images` } },
    { sender: { id: 7, mainFrame }, senderFrame: null },
    (() => {
      const foreign = { url: 'https://example.com/' };
      return { sender: { id: 7, mainFrame: foreign }, senderFrame: foreign };
    })(),
  ];

  it('are refused to anyone but the app’s own main frame', () => {
    const { deps, frame } = make();
    for (const stranger of strangers) {
      frame.setTheme(stranger, 'dark');
      frame.popupMenu(stranger);
    }
    expect(deps.setThemeSource).not.toHaveBeenCalled();
    expect(deps.popup).not.toHaveBeenCalled();
  });

  it('give the accent to the app and to no one else', () => {
    const { frame } = make();
    expect(frame.accent(event)).toBe('#0078d4');
    for (const stranger of strangers) expect(frame.accent(stranger)).toBeNull();
  });

  it('give no accent where the OS has none, or says something that is not a colour, or throws', () => {
    expect(make({ readAccent: () => '' }).frame.accent(event)).toBeNull();
    expect(make({ readAccent: () => 'rebeccapurple' }).frame.accent(event)).toBeNull();
    expect(
      make({
        readAccent: () => {
          throw new Error('not on this OS');
        },
      }).frame.accent(event),
    ).toBeNull();
  });

  it('take only the three appearances', () => {
    const { deps, frame } = make();
    for (const value of ['__proto__', 'toString', 'Dark', 1, null, { toString: () => 'dark' }]) {
      frame.setTheme(event, value);
    }
    expect(deps.setThemeSource).not.toHaveBeenCalled();
    for (const value of ['light', 'dark', 'system']) frame.setTheme(event, value);
    expect(vi.mocked(deps.setThemeSource).mock.calls).toEqual([['light'], ['dark'], ['system']]);
  });

  it('open one menu at a time, and none over a window without the focus', () => {
    const closed: (() => void)[] = [];
    const popup = vi.fn<FrameDeps['popup']>((done) => void closed.push(done));
    const { frame } = make({ popup });
    frame.popupMenu(event);
    frame.popupMenu(event);
    expect(popup).toHaveBeenCalledOnce();
    closed[0]();
    frame.popupMenu(event);
    expect(popup).toHaveBeenCalledTimes(2);

    const unfocused = make({ focused: () => false });
    unfocused.frame.popupMenu(event);
    expect(unfocused.deps.popup).not.toHaveBeenCalled();
  });
});

describe('the menu bar’s commands', () => {
  const window = (url: string, destroyed = false) => {
    const send = vi.fn();
    const target: CommandTarget = {
      isDestroyed: () => destroyed,
      webContents: { mainFrame: { url }, send },
    };
    return { target, send };
  };

  it('are dropped, not thrown, when the page has no frame to send to', () => {
    const broken: CommandTarget = {
      isDestroyed: () => false,
      webContents: {
        get mainFrame(): { url: string } {
          throw new Error('Render frame was disposed');
        },
        send: vi.fn(),
      },
    };
    expect(() => sendCommand(broken, [APP], 'lock')).not.toThrow();
  });

  it('go to the app’s page only', () => {
    const app = window(`${APP}/batches`);
    sendCommand(app.target, [APP], 'settings');
    expect(app.send).toHaveBeenCalledWith(COMMAND_CHANNEL, 'settings');

    for (const other of [window('https://example.com/'), window('not a url'), window(APP, true)]) {
      sendCommand(other.target, [APP], 'settings');
      expect(other.send).not.toHaveBeenCalled();
    }
    expect(() => sendCommand(null, [APP], 'settings')).not.toThrow();
  });

  it('progress goes to the app’s page only, by the same rule', () => {
    const app = window(`${APP}/images`);
    const state = { operation: 'export-library', done: 1, total: 2 };
    sendToApp(app.target, [APP], 'imageprep:transfer-progress', state);
    expect(app.send).toHaveBeenCalledWith('imageprep:transfer-progress', state);
    for (const other of [window('https://example.com/'), window(APP, true)]) {
      sendToApp(other.target, [APP], 'imageprep:transfer-progress', state);
      expect(other.send).not.toHaveBeenCalled();
    }
  });
});

describe('the preload’s listener', () => {
  type Shell = {
    onCommand: (listener: unknown) => () => void;
    popupMenu: (...args: unknown[]) => unknown;
    onTransferProgress: (listener: unknown) => () => void;
    cancelTransfer: (...args: unknown[]) => unknown;
  };
  const load = async () => {
    const heard = new Set<(event: unknown, name: unknown) => void>();
    const invoke = vi.fn();
    let shell: Shell | undefined;
    // The preload watches the page's drops (`preload-drop.test.ts`)
    vi.stubGlobal('window', { addEventListener: () => {} });
    vi.doMock('electron', () => ({
      contextBridge: { exposeInMainWorld: (_: string, api: Shell) => (shell = api) },
      ipcRenderer: {
        invoke,
        on: (_: string, hear: (event: unknown, name: unknown) => void) => heard.add(hear),
        removeListener: (_: string, hear: (event: unknown, name: unknown) => void) =>
          heard.delete(hear),
      },
    }));
    await import('../../src/preload.js');
    const tell = (name: unknown) =>
      heard.forEach((hear) => hear({ sender: 'the ipc event' }, name));
    return { shell: shell!, invoke, tell };
  };
  afterEach(() => {
    vi.doUnmock('electron');
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('hands over the name alone, only of a known command, until it is stopped', async () => {
    const { shell, tell } = await load();
    const listener = vi.fn();
    const stop = shell.onCommand(listener);
    for (const name of COMMANDS) tell(name);
    expect(listener.mock.calls).toEqual(COMMANDS.map((name) => [name]));

    listener.mockClear();
    for (const name of ['__proto__', 'toString', 'quit', 1, { name: 'lock' }, undefined])
      tell(name);
    expect(listener).not.toHaveBeenCalled();
    stop();
    tell('lock');
    expect(listener).not.toHaveBeenCalled();
    expect(() => shell.onCommand('not a function')()).not.toThrow();
  });

  it('knows the commands of a module’s pages too, as main named them when it made the window', async () => {
    const { argv } = process;
    process.argv = [
      ...argv,
      ...preloadArguments({ views: [{ label: 'Sketches', command: 'go-sketches' }] }),
    ];
    try {
      const { shell, tell } = await load();
      const listener = vi.fn();
      shell.onCommand(listener);
      for (const name of ['go-sketches', 'lock', 'go-elsewhere']) tell(name);
      expect(listener.mock.calls).toEqual([['go-sketches'], ['lock']]);
    } finally {
      process.argv = argv;
    }
  });

  it('hands over progress rebuilt from its three fields, and nothing else', async () => {
    const { shell, tell } = await load();
    const listener = vi.fn();
    const stop = shell.onTransferProgress(listener);
    const sent = {
      operation: 'import-folder',
      done: 2,
      total: null,
      name: 'secret.png',
      path: '/home/me/secret.png',
    };
    tell(sent);
    tell(null);
    expect(listener.mock.calls).toEqual([
      [{ operation: 'import-folder', done: 2, total: null }],
      [null],
    ]);
    expect(listener.mock.calls[0]![0]).not.toBe(sent);

    listener.mockClear();
    for (const bad of [
      undefined,
      'import-folder',
      { operation: 'restore', done: 1, total: 1 },
      { operation: 'import-folder', done: '1', total: 1 },
      { operation: 'import-folder', done: -1, total: 1 },
      { operation: 'import-folder', done: 1, total: 1.5 },
      { operation: 'import-folder', done: 1 },
    ])
      tell(bad);
    expect(listener).not.toHaveBeenCalled();
    stop();
    tell(sent);
    expect(listener).not.toHaveBeenCalled();
    expect(() => shell.onTransferProgress(5)()).not.toThrow();
  });

  it('cancels with no argument from the page', async () => {
    const { shell, invoke } = await load();
    shell.cancelTransfer('/etc', { id: 'x' });
    expect(invoke.mock.calls).toEqual([['imageprep:cancel-transfer']]);
  });

  it('opens the menu with no argument from the page', async () => {
    const { shell, invoke } = await load();
    shell.popupMenu('something');
    expect(invoke).toHaveBeenCalledWith('imageprep:popup-menu');
  });
});
