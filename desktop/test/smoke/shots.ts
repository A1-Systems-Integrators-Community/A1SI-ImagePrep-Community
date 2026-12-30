// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * `npm run shots`: pictures of the real app's window on this machine, for looking at the frame. Hand-run on Windows
 * (it captures the window by its handle, buttons and all, with `capture-window.ps1`) or Linux (`desktopCapturer`);
 * not part of any gate.
 * It runs the shell's own code on the built UI (`npm --prefix frontend run build`) and the real engine, in a
 * throwaway profile: the person's own library is never opened. Needs `SHOTS_PICTURES` (a folder of photos to import)
 * and `SHOTS_OUT` (where the PNG files go).
 */
import { app, desktopCapturer, Menu, nativeTheme, protocol } from 'electron';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { shellModule } from '../../src/modules.generated';
import type { Dialogs } from '../../src/bridge/handlers';
import { menuTemplate } from '../../src/branding';
import { sendCommand } from '../../src/commands';
import * as devConfig from '../../src/dev/dev-config';
import { offlineSwitches } from '../../src/policy/offline';
import { registerAppScheme, startShell, type Shell } from '../../src/shell';
import { nodeSidecar } from '../../src/sidecar/command';

const repo = path.resolve(__dirname, '../../../..');
const origin = 'app://imageprep';
const pictures = process.env.SHOTS_PICTURES ?? '';
const out = process.env.SHOTS_OUT ?? '';
if (!pictures || !out) {
  console.error('SHOTS_PICTURES and SHOTS_OUT are required');
  app.exit(2);
}
mkdirSync(out, { recursive: true });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition: () => unknown, what: string, ms = 60000): Promise<void> {
  for (let i = 0; i < ms / 100; i += 1) {
    if (await condition()) return;
    await sleep(100);
  }
  throw new Error(`timed out: ${what}`);
}

const work = mkdtempSync(path.join(tmpdir(), 'imageprep-shots-'));
const dataDir = path.join(work, 'data');
const secrets = { SECRET_KEY: randomBytes(48).toString('base64url') };
const files = readdirSync(pictures)
  .filter((name) => /\.(jpe?g|png)$/i.test(name))
  .sort()
  .map((name) => path.join(pictures, name));

const dialogs: Dialogs = {
  pickImages: async () => files,
  pickFolder: async () => null,
  pickFile: async () => null,
  confirmDrop: async () => false,
  pickExportTarget: async () => null,
  pickLibraryFile: async () => null,
  pickSaveTarget: async () => null,
  pickBackup: async () => null,
  confirmRestore: async () => false,
  restoreDone: async () => undefined,
  engineFailed: async () => new Promise<never>(() => {}),
  pageFailed: async () => new Promise<never>(() => {}),
  pageStuck: async () => 'wait',
  confirmLibrary: async () => false,
  openFailed: async () => {},
};

const run = <T>(shell: Shell, js: string): Promise<T> =>
  shell.window.webContents.executeJavaScript(js) as Promise<T>;

const execFileAsync = promisify(execFile);

/**
 * Asked to draw this very window, Windows needs the app's own thread: a blocking call here would wait for a capture
 * that waits for it. So the capture is a separate process the app does not wait on synchronously.
 */
function powershell(args: string[]): Promise<unknown> {
  return execFileAsync('powershell.exe', [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    path.resolve(__dirname, '../../../test/smoke/capture-window.ps1'),
    ...args,
  ]);
}

/**
 * The window, as it is on screen. On Windows its own handle is drawn with `capture-window.ps1`; on Linux the
 * desktop's window capture (X11) returns the window with the buttons Chromium draws in it.
 */
async function shoot(shell: Shell, name: string, extra: string[] = []): Promise<void> {
  const file = path.join(out, `${name}.png`);
  if (process.platform === 'linux') {
    const id = shell.window.getMediaSourceId();
    const { width, height } = shell.window.getBounds();
    const sources = await desktopCapturer.getSources({
      types: extra.includes('-Screen') ? ['screen'] : ['window'],
      thumbnailSize: { width, height },
    });
    const source = extra.includes('-Screen') ? sources[0] : sources.find((one) => one.id === id);
    if (!source) throw new Error(`no capture source for ${name}`);
    writeFileSync(file, source.thumbnail.toPNG());
  } else {
    const handle = shell.window.getNativeWindowHandle().readBigUInt64LE(0).toString();
    await powershell(['-Hwnd', handle, '-Out', file, ...extra]);
  }
  console.log(`shot ${name}`);
}

/** What the page reads of the window buttons' area (`env(titlebar-area-*)`): it sizes the frame's top bands. */
async function band(shell: Shell, name: string): Promise<void> {
  const seen = await run<string>(
    shell,
    `(() => { const d = document.createElement('div');
      d.style.cssText = 'position:fixed;height:env(titlebar-area-height,0px);width:env(titlebar-area-width,0px);left:env(titlebar-area-x,0px)';
      document.body.append(d); const r = d.getBoundingClientRect(); d.remove();
      return r.x + ',' + r.height + ',' + r.width; })()`,
  );
  console.log(`titlebar area (${name}): x,height,width = ${seen}`);
}

const click = (shell: Shell, name: string) =>
  until(
    () =>
      run<boolean>(
        shell,
        `(() => {
          const found = [...document.querySelectorAll('button, [role="button"]')].find(
            (e) => !e.disabled && (e.getAttribute('aria-label') ?? e.textContent).trim() === ${JSON.stringify(name)});
          found?.click();
          return !!found;
        })()`,
      ).catch(() => false),
    `the button ${name}`,
  );

const sees = (shell: Shell, text: string) =>
  until(
    () =>
      run<boolean>(shell, `document.body.innerText.includes(${JSON.stringify(text)})`).catch(
        () => false,
      ),
    `the text ${text}`,
  );

/** Every picture on the page has loaded (and there is at least one). */
const pictured = (shell: Shell) =>
  until(
    () =>
      run<boolean>(
        shell,
        `(() => { const all = [...document.querySelectorAll('main img')];
          return all.length > 0 && all.every((i) => i.complete && i.naturalWidth > 0); })()`,
      ).catch(() => false),
    'the pictures',
  ).then(() => sleep(400));

const open = (shell: Shell, route: string) =>
  shell.window.loadURL(`${origin}${route}`).catch(() => undefined);

function api<T>(shell: Shell, method: string, route: string, body?: unknown): Promise<T> {
  return run<T>(
    shell,
    `(async () => {
      const unlocked = await (await fetch('/api/v1/local/unlock/', { method: 'POST' })).json();
      const answer = await fetch(${JSON.stringify(route)}, {
        method: ${JSON.stringify(method)},
        headers: { Authorization: 'Bearer ' + unlocked.session.token, 'X-Organization-Id': '1',
          'Content-Type': 'application/json' },
        body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))},
      });
      return answer.status === 204 ? null : answer.json();
    })()`,
  );
}

async function scenario(): Promise<void> {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      menuTemplate({
        platform: process.platform,
        packaged: true,
        onAbout: () => undefined,
        onSwitchProfile: () => undefined,
        views: shellModule.views,
        onCommand: (command) => {
          if (current) sendCommand(current.window, [current.origin], command);
        },
      }),
    ),
  );
  const paths = devConfig.devPaths(repo);
  const shell = startShell(
    {
      mode: 'desktop',
      uiRoot: path.join(repo, 'frontend', 'dist'),
      appFolder: dataDir,
      dataDir,
      installDir: path.join(work, 'shared'),
      sidecar: nodeSidecar(paths.command.executable, path.join(repo, devConfig.ENGINE_SCRIPT), [
        '--data-dir',
        dataDir,
      ]),
      secrets,
    },
    { devTools: false, dialogs, module: shellModule },
  );
  current = shell;
  await until(() => shell.supervisor.session, 'the engine');
  await sees(shell, 'Set up ImagePrep');
  shell.window.focus();
  await sleep(800);
  await shoot(shell, '01-setup');

  await run(
    shell,
    `fetch('/api/v1/local/setup/', { method: 'POST', headers: { 'Content-Type': 'application/json' },
       body: JSON.stringify({ password_protected: false, name: 'Studio' }) }).then((r) => r.status)`,
  );
  await open(shell, '/images');
  await click(shell, 'Import images…');
  await sees(shell, `Imported ${files.length} images.`);
  await click(shell, 'Close');

  const list = (await api<{ results: { id: string }[] }>(shell, 'GET', '/api/v1/images/')).results;
  const folder = await api<{ id: string }>(shell, 'POST', '/api/v1/folders/', {
    name: 'Client work',
  });
  await api(shell, 'POST', '/api/v1/folders/', { name: 'Spring', parent: folder.id });
  await api(shell, 'POST', '/api/v1/folders/', { name: 'Archive' });
  const batches: [string, number, number][] = [
    ['Spring campaign', 0, 9],
    ['Portfolio export', 9, 14],
    ['Social crops', 14, 21],
  ];
  const made: string[] = [];
  for (const [name, from, to] of batches) {
    const batch = await api<{ id: string }>(shell, 'POST', '/api/v1/batches/', { name });
    await api(shell, 'POST', `/api/v1/batches/${batch.id}/images/`, {
      image_ids: list.slice(from, to).map((image) => image.id),
    });
    made.push(batch.id);
  }

  await open(shell, '/images');
  await pictured(shell);
  await shoot(shell, '02-images');

  // One picture selected: its details beside the list
  await run(
    shell,
    `document.querySelector('main img')?.closest('.MuiCard-root')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
  );
  await sees(shell, 'AI Detection Score');
  await sleep(800);
  await shoot(shell, '02b-images-inspector');
  await run(
    shell,
    `[...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('Deselect All'))?.click()`,
  );

  // The Filters panel, and files dragged over the window
  await click(shell, 'Filters');
  await sleep(500);
  await shoot(shell, '02c-filters');
  await run(
    shell,
    `document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
  );
  await sleep(500);
  await run(
    shell,
    `(() => { const t = new DataTransfer(); t.items.add(new File(['x'], 'a.jpg', { type: 'image/jpeg' }));
      window.dispatchEvent(new DragEvent('dragenter', { dataTransfer: t, bubbles: true })); })()`,
  );
  await sleep(500);
  await shoot(shell, '02d-drop-sheet');
  await run(
    shell,
    `(() => { const t = new DataTransfer(); t.items.add(new File(['x'], 'a.jpg', { type: 'image/jpeg' }));
      window.dispatchEvent(new DragEvent('dragleave', { dataTransfer: t, bubbles: true })); })()`,
  );

  await open(shell, '/batches');
  await sees(shell, 'Spring campaign');
  await sleep(600);
  await shoot(shell, '03-batches');

  await open(shell, `/batches/${made[0]}`);
  await pictured(shell);
  await shoot(shell, '04-batch');

  await open(shell, `/images/${list[2].id}`);
  await sees(shell, 'AI Detection Score');
  await sleep(1500);
  await band(shell, '05-image');
  await shoot(shell, '05-image');

  await open(shell, '/images');
  await pictured(shell);
  await click(shell, 'Settings');
  await sees(shell, 'Appearance');
  await sleep(500);
  await shoot(shell, '06-settings');
  await click(shell, 'Close');
  await sleep(500);

  // The application menu, popped under the Menu button as the page's own call does.
  const menu = Menu.getApplicationMenu();
  menu?.popup({ window: shell.window, x: 12, y: 44 });
  await sleep(800);
  await shoot(shell, '07-menu', ['-Screen', '-Escape']);
  await sleep(500);

  await click(shell, 'Toggle sidebar');
  await sleep(600);
  await shoot(shell, '08-sidebar-collapsed');
  await click(shell, 'Toggle sidebar');

  shell.window.setSize(940, 600);
  await sleep(700);
  await shoot(shell, '09-smallest-window');
  shell.window.setSize(1280, 860);

  // Dark: the app's own choice, which the window buttons and menus follow.
  await run(shell, `localStorage.setItem('imageprep_color_scheme', 'dark'); 0`);
  await open(shell, '/images');
  await pictured(shell);
  await sleep(600);
  await shoot(shell, '10-images-dark');
  await open(shell, `/images/${list[2].id}`);
  await sees(shell, 'AI Detection Score');
  await sleep(1500);
  await band(shell, '11-image-dark');
  await shoot(shell, '11-image-dark');
  console.log(`theme source ${nativeTheme.themeSource}`);

  // Light: the window buttons turn light with it.
  await run(shell, `localStorage.setItem('imageprep_color_scheme', 'light'); 0`);
  await open(shell, '/images');
  await pictured(shell);
  await sleep(800);
  await shoot(shell, '12-images-light');
  await open(shell, `/images/${list[2].id}`);
  await sees(shell, 'AI Detection Score');
  await sleep(1500);
  await band(shell, '13-image-light');
  await shoot(shell, '13-image-light');
  console.log(`theme source ${nativeTheme.themeSource}`);

  await shell.stop();
  shell.window.destroy();
}

let current: Shell | null = null;
registerAppScheme();
app.enableSandbox();
for (const [name, value] of offlineSwitches(false)) app.commandLine.appendSwitch(name, value);
app.setPath('userData', mkdtempSync(path.join(tmpdir(), 'imageprep-shots-profile-')));
app.on('window-all-closed', () => {});
setTimeout(() => app.exit(2), 300000);
app.whenReady().then(async () => {
  try {
    await scenario();
    app.exit(0);
  } catch (error) {
    console.error(`failed: ${(error as Error).message}`);
    app.exit(1);
  }
});
void protocol;
