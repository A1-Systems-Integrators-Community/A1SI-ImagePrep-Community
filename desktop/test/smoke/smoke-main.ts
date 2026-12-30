// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * `npm run smoke`: the shell's own code in a real Electron, against throwaway loopback servers and the Node stub sidecar.
 * It checks what unit tests cannot: what Chromium actually sends (images, redirects), the CSP on
 * `app://`, the renderer's isolation and the navigation rules. Needs node on PATH and a display. Exits 1 on any failure.
 */
import './quiet';
import { app, nativeImage, nativeTheme, session } from 'electron';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { contentSecurityPolicy } from '../../src/policy/csp';
import { nativeTray } from '../../src/bridge/register';
import { iconFile, menuTemplate, trayTemplateFile } from '../../src/branding';
import { sendCommand } from '../../src/commands';
import type { AddedCall, ShellModule } from '../../src/modules';
import { shellModule as built } from '../../src/modules.generated';
import { offlineSwitches } from '../../src/policy/offline';
import type { TrayActions } from '../../src/tray';
import { registerAppScheme, startShell, type Shell } from '../../src/shell';
import type { Dialogs } from '../../src/bridge/handlers';
import { crashMessage } from '../../src/crash';
import { windowColor } from '../../src/frame';
import { nodeSidecar } from '../../src/sidecar/command';
import { engineRequest } from '../../src/sidecar/request';
import { ownChecks } from './own-checks';

interface Seen {
  server: string;
  method: string;
  path: string;
  token: string | undefined;
  main: string | undefined;
  headers: IncomingHttpHeaders;
}

const seen: Seen[] = [];
const results: { check: string; ok: boolean }[] = [];
const check = (name: string, ok: boolean) => results.push({ check: name, ok });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function serve(name: string): Promise<[Server, string]> {
  const server = createServer((request, response) => {
    seen.push({
      server: name,
      method: request.method ?? '',
      path: request.url ?? '',
      token: request.headers['x-imageprep-launch-token'] as string | undefined,
      main: request.headers['x-imageprep-main-token'] as string | undefined,
      headers: request.headers,
    });
    const cors = {
      'Access-Control-Allow-Origin': request.headers.origin ?? '*',
      'Access-Control-Allow-Headers': 'authorization, x-imageprep-launch-token',
    };
    if (request.url?.endsWith('/file')) {
      response.writeHead(200, { 'Content-Disposition': 'attachment; filename="file.txt"' });
      response.end('the file');
      return;
    }
    response.writeHead(200, { ...cors, 'Content-Type': 'text/html' });
    response.end('<!doctype html><title>smoke</title>');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve([server, `http://127.0.0.1:${port}`]);
    });
  });
}

const run = <T>(shell: Shell, js: string): Promise<T> =>
  shell.window.webContents.executeJavaScript(js) as Promise<T>;

async function loaded(shell: Shell, prefix: string): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    const contents = shell.window.webContents;
    if (contents.getURL().startsWith(prefix) && !contents.isLoading()) return;
    await sleep(50);
  }
  throw new Error(`never loaded ${prefix}`);
}

const requestTo = (server: string, url: string, method = 'GET') =>
  seen.filter((s) => s.server === server && s.path === url && s.method === method).at(-1);

const stubSidecar = (mode?: string) => {
  const node = execFileSync(process.platform === 'win32' ? 'node.exe' : 'node', [
    '-p',
    'process.execPath',
  ])
    .toString()
    .trim();
  return nodeSidecar(
    node,
    path.resolve(__dirname, '../../../test/stub-sidecar/stub-sidecar.mjs'),
    mode ? [mode] : [],
  );
};

const until = async (condition: () => boolean, ms = 10000) => {
  for (let i = 0; i < ms / 50 && !condition(); i += 1) await sleep(50);
  return condition();
};

/** The page asks for a download and a restore: main streams to a file, and the sidecar restarts after the restore. */
async function transferChecks(shell: Shell, mode: string): Promise<void> {
  const context = `sessionToken: '${'s'.repeat(40)}', organizationId: 'org-1'`;
  const saved = await run<Record<string, unknown>>(
    shell,
    `window.imageprepShell.download({ ${context}, kind: 'image', id: 'i-1' })`,
  );
  const file = path.join(saveFolder, 'big.bin');
  check(
    `${mode}: a download streams to the chosen file`,
    saved.kind === 'saved' && saved.bytes === 8 * 1024 * 1024 && existsSync(file),
  );
  check(
    `${mode}: with the contents and nothing left beside it`,
    readFileSync(file)[7 * 1024 * 1024] === 7 && readdirSync(saveFolder).join() === 'big.bin',
  );
  check(
    `${mode}: and without the main token`,
    (await stubCalls(shell)).some((c) => c.download === true && c.main_sent === false),
  );
  rmSync(file);
  const refusedRoute = await run<Record<string, unknown>>(
    shell,
    `window.imageprepShell.download({ ${context}, kind: 'image', id: '../../x' })`,
  );
  check(
    `${mode}: a download id that is a path is refused`,
    refusedRoute.code === 'invalid_arguments',
  );

  const pid = shell.supervisor.pid;
  const before = notices.length;
  await run(shell, `window.imageprepShell.restoreBackup({ ${context} }).catch(() => null); true`);
  check(`${mode}: a restore says so`, await until(() => notices.length > before));
  check(
    `${mode}: and restarts the sidecar`,
    await until(() => !!shell.supervisor.session && shell.supervisor.pid !== pid),
  );
}

/** The window's size and place are kept between launches: moved and resized, a second window opens the same. */
async function windowChecks(): Promise<void> {
  const uiRoot = mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-ui-'));
  writeFileSync(path.join(uiRoot, 'index.html'), '<!doctype html><title>smoke</title>');
  const stateFile = path.join(
    mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-state-')),
    'window-state.json',
  );
  const start = () =>
    startShell(
      {
        mode: 'desktop',
        uiRoot,
        dataDir: work,
        installDir: shared,
        appFolder: work,
        sidecar: stubSidecar(),
      },
      { devTools: false, dialogs, stateFile },
    );
  const first = start();
  check('a first launch opens at the default size', first.window.getSize()[0] === 1280);
  first.window.setBounds({ x: 80, y: 60, width: 1050, height: 720 });
  // Written a moment after the last change
  check('the size is written to the state file', await until(() => existsSync(stateFile), 5000));
  await sleep(800);
  const kept = JSON.parse(readFileSync(stateFile, 'utf8')) as Record<string, unknown>;
  check(
    'with the size it has',
    kept.width === 1050 && kept.height === 720 && kept.maximized === false,
  );
  const normal = first.window.getNormalBounds();
  await first.stop();
  first.window.destroy();

  const second = start();
  const again = second.window.getNormalBounds();
  check(
    'the next launch opens the same size, and in the same place',
    again.width === normal.width &&
      again.height === normal.height &&
      again.x === normal.x &&
      again.y === normal.y,
  );
  // Maximised is kept too, written as the window closes, from the size it goes back to
  second.window.maximize();
  await sleep(300);
  second.window.close();
  check(
    'a window closed maximised is kept as maximised, with its normal size',
    await until(() => {
      const closed = JSON.parse(readFileSync(stateFile, 'utf8')) as Record<string, unknown>;
      return closed.maximized === true && closed.width === normal.width;
    }, 5000),
  );
  await second.stop();
  const third = start();
  check('and opens maximised again', await until(() => third.window.isMaximized(), 5000));
  await third.stop();
  third.window.destroy();
}

/** A drop as the OS delivers it (Chromium's own drag input, so its events are trusted and the files are the disk's). */
async function dragFiles(shell: Shell, files: string[]): Promise<void> {
  const debug = shell.window.webContents.debugger;
  debug.attach('1.3');
  const data = { items: [], files, dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await debug.sendCommand('Input.dispatchDragEvent', { type, x: 200, y: 200, data });
  }
  debug.detach();
  await sleep(200);
}

/** Dropped files and folders are imported by path, which only the preload and main see. */
async function dropChecks(shell: Shell, mode: string): Promise<void> {
  const root = mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-drop-'));
  const file = path.join(root, 'a.jpg');
  writeFileSync(file, 'x');
  const folder = path.join(root, 'holiday');
  mkdirSync(folder);
  const call = `window.imageprepShell.importDropped({ sessionToken: '${'s'.repeat(40)}', organizationId: 'org-1' })`;
  await run(
    shell,
    `window.__dropped = 0;
     for (const type of ['dragenter', 'dragover', 'drop']) {
       window.addEventListener(type, (event) => {
         event.preventDefault();
         if (type === 'drop') window.__dropped += 1;
         if (type === 'drop' && event.isTrusted) window.__files = [...event.dataTransfer.files];
       });
     }
     0`,
  );
  const answer = () => run<Record<string, unknown>>(shell, call);

  await run(
    shell,
    `(() => {
      const data = new DataTransfer();
      data.items.add(new File(['x'], 'made.jpg'));
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: data, cancelable: true }));
    })()`,
  );
  check(
    `${mode}: a drop the page made imports nothing`,
    (await answer()).code === 'nothing_dropped',
  );

  const before = confirmed.length;
  await dragFiles(shell, [file, folder]);
  check(`${mode}: a real drop reaches the page`, (await run(shell, 'window.__dropped')) === 2);
  const imported = await answer();
  check(`${mode}: and is imported`, imported.kind === 'imported');
  check(
    `${mode}: after the folder, with its full path, is confirmed`,
    confirmed.slice(before).join() === `folders:${folder}`,
  );
  const sent = JSON.stringify(await stubCalls(shell));
  check(
    `${mode}: the paths reached the sidecar from main`,
    sent.includes(JSON.stringify(file)) && sent.includes(JSON.stringify(folder)),
  );
  check(`${mode}: once: a second call has nothing`, (await answer()).code === 'nothing_dropped');
  await dragFiles(shell, [file]);
  const probe = () => run<Record<string, unknown>>(shell, 'window.imageprepShell.dropProbe({})');
  const probed = await probe();
  check(
    `${mode}: a call a module adds gets a drop’s paths, which the page never sees`,
    probed.kind === 'probed' && probed.paths === 1 && !JSON.stringify(probed).includes(file),
  );
  check(`${mode}: once too`, (await probe()).paths === 0);
  await ownChecks()?.onStub(
    {
      check,
      run: (js) => run(shell, js),
      drop: (files) => dragFiles(shell, files),
      file,
    },
    mode,
  );
  // The same real files, which do have paths, in a drop the page made: only the preload's trust check stops it
  await run(
    shell,
    `(() => {
      const data = new DataTransfer();
      for (const file of window.__files) data.items.add(file);
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: data, cancelable: true }));
    })()`,
  );
  check(
    `${mode}: the real files replayed by the page import nothing`,
    (await answer()).code === 'nothing_dropped',
  );
}

/** A page whose process dies is said so, and "Reload" gives a page that works. */
async function pageCrashChecks(shell: Shell, mode: string, origin: string): Promise<void> {
  // A restore just before this brings another engine, and the page is loaded again: let that finish first.
  await sleep(500);
  await loaded(shell, origin);
  const before = pageFailures;
  await stub(shell, '/__busy/1');
  await run(
    shell,
    `void window.imageprepShell.importFolder({ sessionToken: '${'s'.repeat(40)}', organizationId: 'org-1' }); 0`,
  );
  await sleep(500);
  shell.window.webContents.forcefullyCrashRenderer();
  check(
    `${mode}: a page that crashes shows the dialog`,
    await until(() => pageFailures === before + 1),
  );
  await sleep(300);
  await loaded(shell, origin);
  check(
    `${mode}: and "Reload" loads it again, with its bridge`,
    (await run<string>(shell, 'typeof window.imageprepShell.importImages')) === 'function',
  );
  const resumed = await run<{ operation?: string; result?: { imported?: number } } | null>(
    shell,
    'window.imageprepShell.resumeTransfer()',
  );
  check(
    `${mode}: which hears how the import it lost ended`,
    resumed?.operation === 'import-folder' && resumed.result?.imported === 1,
  );
  await stub(shell, '/__busy/0');
}

/** A page that hangs is said so (Chromium takes 15 s or more to be sure), and "Reload" gives one that works. */
async function pageStuckChecks(shell: Shell, origin: string): Promise<void> {
  const crashed = pageFailures;
  await run(shell, `setTimeout(() => { for (;;); }, 0); 0`);
  await sleep(100);
  // Chromium notices by an input that is not taken
  const press = { type: 'keyDown', keyCode: 'A' } as const;
  shell.window.webContents.sendInputEvent(press);
  // A question to the page that hangs would end with it, so the next page's own word is waited for
  let another = false;
  shell.window.webContents.once('did-finish-load', () => (another = true));
  check('a page that hangs shows the dialog', await until(() => stuckPages === 1, 45_000));
  await until(() => another);
  await loaded(shell, origin);
  check(
    'and "Reload" ends it and loads another, with its bridge',
    (await run<string>(shell, 'typeof window.imageprepShell.importImages')) === 'function',
  );
  check('with no word of a crash', pageFailures === crashed && stuckPages === 1);
}

/** Closing the window: quits when nothing runs, waits in the tray while the engine is at work. */
async function trayChecks(): Promise<void> {
  const uiRoot = mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-ui-'));
  writeFileSync(path.join(uiRoot, 'index.html'), '<!doctype html><title>smoke</title>');
  // A fake tray, to press its items, and a fake quit, so this process goes on
  const trays: { actions: TrayActions; destroyed: boolean }[] = [];
  let quits = 0;
  const shell = startShell(
    {
      mode: 'desktop',
      uiRoot,
      dataDir: work,
      installDir: shared,
      appFolder: work,
      sidecar: stubSidecar(),
    },
    {
      devTools: false,
      dialogs,
      tray: (actions) => {
        const tray = { actions, destroyed: false };
        trays.push(tray);
        return { destroy: () => (tray.destroyed = true) };
      },
      quit: () => (quits += 1),
      trayPollMs: 200,
    },
  );
  await sidecarSession(shell);
  await loaded(shell, 'app://imageprep/');
  const busy = (on: boolean) => stub(shell, `/__busy/${on ? 1 : 0}`);

  shell.window.close();
  check('closing an idle window quits', await until(() => quits === 1));
  check('with no tray icon', trays.length === 0);

  await busy(true);
  shell.window.close();
  check(
    'closing while the engine works hides the window behind a tray icon',
    (await until(() => trays.length === 1)) && !shell.window.isVisible(),
  );
  trays[0]?.actions.open();
  check(
    '"Open" brings the window back and ends the icon',
    await until(() => shell.window.isVisible() && trays[0]?.destroyed === true),
  );
  shell.window.close();
  await until(() => trays.length === 2);
  await sleep(700);
  check('it stays while the work goes on', quits === 1);
  await busy(false);
  check('and quits when the work ends', await until(() => quits === 2, 5000));

  // Windows keeps a hidden window minimised, which must not read as come back
  shell.window.show();
  shell.window.minimize();
  await until(() => shell.window.isMinimized());
  await busy(true);
  shell.window.close();
  await until(() => trays.length === 3);
  await sleep(700);
  check('closed while minimised, it keeps its icon', trays[2]?.destroyed === false);
  trays[2]?.actions.open();
  check(
    'and "Open" brings it back on screen',
    await until(() => shell.window.isVisible() && !shell.window.isMinimized()),
  );
  shell.window.minimize();
  await until(() => shell.window.isMinimized());
  shell.window.close();
  await until(() => trays.length === 4);
  await busy(false);
  check('and it still quits when the work ends', await until(() => quits === 3, 5000));

  // The real icon, from the committed set
  const icons = path.resolve(__dirname, '../../../build.generated/icons/png');
  check('the tray’s images load', !nativeImage.createFromPath(iconFile(icons, 16)).isEmpty());
  nativeTray(
    icons,
    trayTemplateFile(false, '', path.resolve(icons, '../../../..')),
  )({ open: () => {}, quit: () => {} }).destroy();
  await shell.stop();
  shell.window.destroy();
}

/** A sidecar that crashes past its restarts shows the dialog; "Try again" starts it again. */
async function crashChecks(): Promise<void> {
  const uiRoot = mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-ui-'));
  writeFileSync(path.join(uiRoot, 'index.html'), '<!doctype html><title>smoke</title>');
  const shell = startShell(
    {
      mode: 'desktop',
      uiRoot,
      dataDir: work,
      installDir: shared,
      appFolder: work,
      sidecar: stubSidecar('crash-after-ready'),
    },
    { devTools: false, dialogs },
  );
  check(
    'a sidecar that gives up shows the crash dialog',
    await until(() => crashes.length === 1, 20000),
  );
  check('with a message', crashes[0] === crashMessage(1));
  check('and trying again runs it again', await until(() => crashes.length === 2, 20000));
  await shell.stop();
  shell.window.destroy();
}

async function sidecarSession(shell: Shell) {
  for (let i = 0; i < 200 && !shell.supervisor.session; i += 1) await sleep(50);
  return shell.supervisor.session;
}

const work = mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-data-'));
const shared = path.join(work, 'shared');
const saveFolder = mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-save-'));
const notices: boolean[] = [];
const crashes: string[] = [];
const confirmed: string[] = [];
let pageFailures = 0;
let stuckPages = 0;
/** What is compiled in, and a call that says how many paths of a drop reached main. */
const dropProbe: AddedCall = {
  dropped: true,
  run: async (_tools, _options, dropped) => ({
    kind: 'probed',
    paths: Array.isArray(dropped) ? dropped.length : -1,
  }),
};
const shellModule: ShellModule = { ...built, calls: { ...built.calls, dropProbe } };
const picked = ['/tmp/smoke/a.jpg', '/tmp/smoke/bad.xyz', '/tmp/smoke/dup.png'];
let exportGate: Promise<void> = Promise.resolve();
const dialogs: Dialogs = {
  pickImages: async () => picked,
  pickFolder: async () => '/tmp/smoke/folder',
  pickFile: async () => '/tmp/smoke/tree.sketch',
  confirmDrop: async (kind, paths) => {
    confirmed.push(`${kind}:${paths.join()}`);
    return true;
  },
  pickExportTarget: async () => {
    // A test holds the dialog open (a page script stacking dialogs)
    await exportGate;
    return '/tmp/smoke/exists.imageprep';
  },
  pickLibraryFile: async () => '/tmp/smoke/lib.imageprep',
  pickSaveTarget: async (suggested) => path.join(saveFolder, suggested),
  pickBackup: async (folder) => path.join(folder, 'imageprep-20260101-000000.sqlite3'),
  confirmRestore: async () => true,
  restoreDone: async (restored) => void notices.push(restored),
  engineFailed: async (message) => {
    crashes.push(message);
    // The first choice tries again; after that the dialog is left open.
    return crashes.length === 1 ? 'retry' : new Promise<never>(() => {});
  },
  pageFailed: async () => {
    pageFailures += 1;
    return 'reload';
  },
  confirmLibrary: async () => false,
  openFailed: async () => {},
  pageStuck: async () => {
    stuckPages += 1;
    return 'reload';
  },
};

/** A GET to the stub engine, as main makes one; its JSON. */
function stub<T = unknown>(shell: Shell, url: string): Promise<T> {
  const engine = shell.supervisor.session;
  return new Promise((resolve, reject) => {
    if (!engine) return reject(new Error('no engine'));
    const asked = engineRequest(engine, { method: 'GET', path: url });
    asked.on('error', reject);
    asked.on('response', (response) => {
      let data = '';
      response.on('data', (chunk) => (data += chunk));
      response.on('end', () => resolve(JSON.parse(data) as T));
    });
    asked.end();
  });
}

/** What it recorded. */
const stubCalls = (shell: Shell) => stub<Record<string, unknown>[]>(shell, '/__calls');

/** The window's appearance call, in a real Electron: the three words set the theme, anything else is ignored. */
async function appearanceChecks(shell: Shell, mode: string): Promise<void> {
  const set = (value: string) =>
    run(shell, `window.imageprepShell.setTheme(${JSON.stringify(value)}).then(() => 0)`);
  await set('dark');
  check(`${mode}: setTheme('dark') sets the theme`, nativeTheme.themeSource === 'dark');
  const behind = () => shell.window.getBackgroundColor().toLowerCase();
  const dark = windowColor(process.platform, true).toLowerCase();
  check(`${mode}: and the window behind the page is dark`, await until(() => behind() === dark));
  await set('toString');
  await set('Light');
  await set('__proto__');
  check(`${mode}: anything but the three words is ignored`, nativeTheme.themeSource === 'dark');
  await set('system');
  check(`${mode}: and 'system' puts it back`, nativeTheme.themeSource === 'system');
  // The OS accent: a colour as #rrggbb where the OS has one (macOS, Windows), nothing on Linux
  const accent = await run<string | null>(shell, 'window.imageprepShell.getAccent()');
  check(
    `${mode}: getAccent answers #rrggbb or nothing`,
    accent === null || /^#[0-9a-f]{6}$/.test(accent),
  );
  if (process.platform === 'linux') check(`${mode}: and nothing on Linux`, accent === null);
}

/** The menu bar: a real menu item chosen in main reaches the page as its name, and nothing after the page stops listening. */
async function menuChecks(shell: Shell, mode: string): Promise<void> {
  await run(
    shell,
    `window.__heard = []; window.__stop = window.imageprepShell.onCommand((name) => window.__heard.push(name)); 0`,
  );
  const template = menuTemplate({
    platform: process.platform,
    packaged: true,
    onAbout: () => undefined,
    onSwitchProfile: () => undefined,
    onCommand: (command) => sendCommand(shell.window, [shell.origin], command),
  });
  const lock = template
    .flatMap((top) => (top.submenu as { label?: string; click?: () => void }[]) ?? [])
    .find((item) => item.label === 'Lock');
  lock?.click?.();
  await sleep(300);
  check(
    `${mode}: a menu item chosen in main is heard by the page`,
    JSON.stringify(await run(shell, 'window.__heard')) === '["lock"]',
  );
  await run(shell, 'window.__stop(); 0');
  sendCommand(shell.window, [shell.origin], 'settings');
  await sleep(300);
  check(
    `${mode}: nothing is heard after the page stops listening`,
    JSON.stringify(await run(shell, 'window.__heard')) === '["lock"]',
  );
}

const SHARED_FUNCTIONS = [
  'cancelTransfer',
  'download',
  'exportLibrary',
  'getAccent',
  'importDropped',
  'importFolder',
  'importImages',
  'importLibrary',
  'importOpened',
  'onCommand',
  'onEngineState',
  'onTransferProgress',
  'popupMenu',
  'restoreBackup',
  'resumeTransfer',
  'setTheme',
];

/** The preload bridge: functions that open dialogs in main, the window's two calls, the menu bar's commands; the main token never from the page. */
async function bridgeChecks(shell: Shell, mode: string): Promise<void> {
  const bearer = 's'.repeat(40);
  const page = await run<Record<string, unknown>>(
    shell,
    `(async () => {
      const shellApi = window.imageprepShell;
      const context = { sessionToken: '${bearer}', organizationId: 'org-1' };
      const forged = await fetch('/api/v1/images/import/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-ImagePrep-Main-Token': 'forged' },
        body: JSON.stringify({ paths: ['/etc/passwd'] }),
      }).then((r) => r.status).catch((e) => String(e));
      return {
        keys: Object.keys(shellApi ?? {}).sort().join(),
        node: [typeof require, typeof process, typeof ipcRenderer].join(),
        forged,
        smuggled: await shellApi.importImages({ ...context, paths: ['/etc/passwd'] }),
        images: await shellApi.importImages({ ...context, folderId: 'f-1' }),
        folder: await shellApi.importFolder(context),
        smuggledFolder: await shellApi.importFolder({ ...context, path: '/etc' }),
        exported: await shellApi.exportLibrary(context),
        imported: await shellApi.importLibrary(context),
        opened: await shellApi.importOpened(context),
        junk: await shellApi.exportLibrary('nope'),
      };
    })()`,
  );
  const same = (value: unknown, expected: string) => JSON.stringify(value) === expected;
  check(
    `${mode}: the page has exactly the bridge functions`,
    page.keys === [...SHARED_FUNCTIONS, ...Object.keys(shellModule.calls ?? {})].sort().join(),
  );
  check(
    `${mode}: no Node or ipcRenderer in the page`,
    page.node === 'undefined,undefined,undefined',
  );
  await menuChecks(shell, mode);
  await appearanceChecks(shell, mode);
  // Dev's stand-in UI server doesn't proxy to the sidecar; desktop mode's handler does.
  check(`${mode}: a forged main token from the page gets 403`, page.forged === 403);
  check(
    `${mode}: asked for a library opened from the system when none was, main asks nobody`,
    same(page.opened, '{"kind":"cancelled"}'),
  );
  check(
    `${mode}: a path from the page is refused before a dialog`,
    same(page.smuggled, '{"kind":"error","code":"invalid_arguments"}'),
  );
  check(
    `${mode}: import returns counts and names, no paths`,
    same(
      page.images,
      '{"kind":"imported","imported":1,"duplicates":1,"refused":[{"name":"bad.xyz","code":"unsupported_type"}]}',
    ),
  );
  check(
    `${mode}: a folder import answers counts and names, no paths`,
    same(
      page.folder,
      '{"kind":"imported","imported":1,"duplicates":0,"refused":[{"name":"bad.png","code":"invalid_image"}],"skipped":{"symlink":1}}',
    ),
  );
  check(
    `${mode}: a folder from the page is refused before a dialog`,
    same(page.smuggledFolder, '{"kind":"error","code":"invalid_arguments"}'),
  );
  check(
    `${mode}: an export that exists returns a code, not the server text`,
    same(page.exported, '{"kind":"error","code":"exists","status":409}'),
  );
  check(
    `${mode}: a library import returns counts`,
    same(
      page.imported,
      '{"kind":"library-imported","counts":{"images":3},"duplicates":1,"skipped":{"invalid_image":2}}',
    ),
  );
  check(
    `${mode}: junk arguments are refused`,
    same(page.junk, '{"kind":"error","code":"invalid_arguments"}'),
  );

  const calls = await stubCalls(shell);
  const fromMain = calls.filter((c) => c.main_ok === true);
  check(`${mode}: the main token reached the sidecar from main`, fromMain.length === 4);
  check(
    `${mode}: with the session and organization the page gave`,
    fromMain.every((c) => c.bearer === `Bearer ${bearer}` && c.org === 'org-1'),
  );
  check(
    `${mode}: the sidecar saw only dialog paths`,
    !JSON.stringify(fromMain).includes('/etc/passwd'),
  );
  const fromPage = calls.filter((c) => !c.main_ok);
  const told = await run<unknown[]>(
    shell,
    `(async () => {
      const heard = [];
      const stop = window.imageprepShell.onTransferProgress((progress) => heard.push(progress));
      await window.imageprepShell.exportLibrary({ sessionToken: '${bearer}', organizationId: 'org-1' });
      await new Promise((resolve) => setTimeout(resolve, 300));
      stop();
      return heard;
    })()`,
  );
  check(
    `${mode}: the page hears which export runs, its counts, and that it ended`,
    same(told, '[{"operation":"export-library","done":0,"total":null},null]'),
  );
  check(
    `${mode}: there is nothing to cancel when nothing runs`,
    (await run<boolean>(shell, 'window.imageprepShell.cancelTransfer()')) === false,
  );

  // A second call while a dialog is open is refused, and opens none; a Cancel stops the one that is there
  let release: () => void = () => {};
  exportGate = new Promise<void>((resolve) => (release = resolve));
  const stacked = await run<Record<string, unknown>>(
    shell,
    `(async () => {
      const context = { sessionToken: '${bearer}', organizationId: 'org-1' };
      const first = window.imageprepShell.exportLibrary(context);
      const second = await window.imageprepShell.exportLibrary(context);
      const third = await window.imageprepShell.importLibrary(context);
      const cancelled = await window.imageprepShell.cancelTransfer();
      window.__first = first;
      return { second, third, cancelled };
    })()`,
  );
  release();
  const ended = await run<unknown>(shell, 'window.__first');
  check(
    `${mode}: a second export while a dialog is open is busy`,
    same(stacked.second, '{"kind":"error","code":"busy"}'),
  );
  check(
    `${mode}: and so is an import beside it`,
    same(stacked.third, '{"kind":"error","code":"busy"}'),
  );
  check(
    `${mode}: a cancelled export writes nothing`,
    stacked.cancelled === true && same(ended, '{"kind":"export-cancelled"}'),
  );
  check(
    `${mode}: the Cancel reached the sidecar from main, with no session`,
    (await stubCalls(shell)).some(
      (c) => String(c.path).endsWith('/cancel/') && c.main_ok === true && c.bearer === undefined,
    ),
  );

  check(
    `${mode}: the page's own call carried no main token`,
    fromPage.length === 1 && fromPage[0]?.main_sent === false,
  );
}

async function devMode(): Promise<void> {
  // A server stands in for Vite's: it has the page, and the shell answers the page's /api/ itself.
  const [ui, uiOrigin] = await serve('ui');
  const [other, otherOrigin] = await serve('other');
  const shell = startShell(
    {
      mode: 'dev',
      uiOrigin,
      sidecar: stubSidecar(),
      navigation: [
        { origin: uiOrigin, pathPrefix: '/' },
        { origin: otherOrigin, pathPrefix: '/bucket/' },
      ],
      requestOrigins: [uiOrigin, otherOrigin],
      dataDir: work,
      installDir: shared,
      appFolder: work,
    },
    { devTools: false, dialogs, module: shellModule },
  );
  check('the dev shell started the sidecar', !!(await sidecarSession(shell)));
  await loaded(shell, uiOrigin);

  const page = await run<{ matches: boolean; image: boolean }>(
    shell,
    `(async () => {
      const forged = { 'X-ImagePrep-Launch-Token': 'forged', 'X-ImagePrep-Main-Token': 'forged' };
      await fetch('${uiOrigin}/same-origin', { headers: forged });
      await fetch('${otherOrigin}/plain');
      return {
        matches: (await (await fetch('${uiOrigin}/api/v1/data', { headers: forged })).json()).token_matches,
        image: await new Promise((done) => {
          const image = new Image();
          image.onload = () => done(image.naturalWidth === 1);
          image.onerror = () => done(false);
          image.src = '${uiOrigin}/api/image';
        }),
      };
    })()`,
  );
  check('the shell answers an /api/ fetch, with the real token over a forged one', page.matches);
  check('and an /api/ <img>', page.image);
  check('the dev server never hears of either', !seen.some((s) => s.path.startsWith('/api/')));
  check('another origin gets no token', requestTo('other', '/plain')?.token === undefined);
  const own = requestTo('ui', '/same-origin');
  check('forged headers are removed', !!own && own.token === undefined && own.main === undefined);
  check('the page load carries none', requestTo('ui', '/')?.token === undefined);
  await run(shell, `location.href = '/api/image'; true`);
  await sleep(300);
  check(
    'a navigation to /api/ is refused in dev too',
    shell.window.webContents.getURL() === `${uiOrigin}/`,
  );

  await run(shell, `location.href = '${otherOrigin}/away'; true`);
  await sleep(500);
  check('navigation away is refused', shell.window.webContents.getURL() === `${uiOrigin}/`);
  check('and sends nothing', !requestTo('other', '/away'));
  check('window.open is denied', await run(shell, `window.open('${otherOrigin}/pop') === null`));

  // The page starts no download, whatever it is of: the bridge's is the only one, and main opens its dialog.
  const downloads: boolean[] = [];
  session.defaultSession.on('will-download', (event) => {
    downloads.push(event.defaultPrevented);
    event.preventDefault(); // so that a failure here opens no dialog
  });
  const click = (href: string) =>
    run(
      shell,
      `(() => { const a = document.createElement('a'); a.href = ${href}; a.download = 'ImagePrep Update.command'; a.click(); })()`,
    );
  for (const [what, href] of [
    ['a file it made', "URL.createObjectURL(new Blob(['echo']))"],
    ['a data link', "'data:application/octet-stream,echo'"],
    ['an address it may load from', `'${otherOrigin}/bucket/file'`],
  ] as const) {
    downloads.length = 0;
    await click(href);
    for (let i = 0; i < 100 && downloads.length === 0; i += 1) await sleep(50);
    check(`the page cannot save ${what}`, downloads.length === 1 && downloads[0] === true);
  }
  const fetched = requestTo('other', '/bucket/file');
  check('and that address was not told the token', !!fetched && fetched.token === undefined);
  check('the window stays on the app', shell.window.webContents.getURL() === `${uiOrigin}/`);
  await click(`'${otherOrigin}/elsewhere/file'`);
  await sleep(500);
  check('an attachment outside the path is refused', !requestTo('other', '/elsewhere/file'));

  await bridgeChecks(shell, 'dev');
  await transferChecks(shell, 'dev');
  await dropChecks(shell, 'dev');
  await pageCrashChecks(shell, 'dev', uiOrigin);
  await shell.stop();
  shell.window.destroy();
  for (const server of [ui, other]) server.close();
}

async function desktopMode(): Promise<void> {
  const uiRoot = mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-ui-'));
  writeFileSync(path.join(uiRoot, 'index.html'), '<!doctype html><title>smoke</title>');
  const shell = startShell(
    {
      mode: 'desktop',
      uiRoot,
      dataDir: work,
      installDir: shared,
      appFolder: work,
      sidecar: stubSidecar(),
    },
    { devTools: false, dialogs, module: shellModule },
  );
  check('the stub sidecar is ready', !!(await sidecarSession(shell)));
  await sleep(500);
  await loaded(shell, 'app://imageprep/');

  const page = await run<Record<string, unknown>>(
    shell,
    `(async () => {
      // The page calls its own origin; the shell forwards it with the real token over a forged one.
      const answer = await (await fetch('/api/v1/data', {
        headers: { 'X-ImagePrep-Launch-Token': 'forged' },
      })).json();
      let remoteBlocked = false;
      try { await fetch('https://example.com/'); } catch { remoteBlocked = true; }
      return {
        matches: answer.token_matches,
        image: await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => resolve(img.naturalWidth === 1);
          img.onerror = () => resolve(false);
          img.src = '/api/image';
        }),
        remoteBlocked,
        node: [typeof require, typeof process, typeof module, typeof Buffer].join(),
        csp: (await fetch('app://imageprep/')).headers.get('content-security-policy'),
      };
    })()`,
  );
  await bridgeChecks(shell, 'desktop');
  check('the sidecar receives the real token over a forged one', page.matches === true);
  check('an <img> of /api/ still gets the token', page.image === true);
  await run(shell, `location.href = '/api/image'; true`);
  await sleep(300);
  check(
    'a page that goes to /api/ stays where it is',
    shell.window.webContents.getURL() === 'app://imageprep/',
  );
  const navigated = await shell.window.webContents
    .loadURL('app://imageprep/api/image')
    .then(() => true)
    .catch(() => false);
  check('a navigation to /api/ is refused', !navigated);
  const direct = await shell.window.webContents.session
    .fetch('app://imageprep/api/image', { headers: { 'Sec-Fetch-Mode': 'navigate' } })
    .catch(() => null);
  check('a request marked as a navigation gets 403', direct?.status === 403);
  check('a remote fetch is blocked', page.remoteBlocked === true);
  check('no Node in the renderer', page.node === 'undefined,undefined,undefined,undefined');
  check('the CSP names no other origin', page.csp === contentSecurityPolicy());

  await transferChecks(shell, 'desktop');
  await dropChecks(shell, 'desktop');
  await pageCrashChecks(shell, 'desktop', 'app://imageprep/');
  await pageStuckChecks(shell, 'app://imageprep/');
  const pid = shell.supervisor.pid;
  await shell.stop();
  check('no session after stop', shell.supervisor.session === null && pid !== undefined);
  shell.window.destroy();
}

registerAppScheme();
app.enableSandbox();
// The stand-in servers are on loopback, as the dev server is (`smoke-offline.ts` has the packaged app's switches).
for (const [name, value] of offlineSwitches(true)) app.commandLine.appendSwitch(name, value);
app.setPath('userData', mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-')));
app.on('window-all-closed', () => {});
setTimeout(() => app.exit(2), 120000);

app.whenReady().then(async () => {
  try {
    await devMode();
    await desktopMode();
    await windowChecks();
    await trayChecks();
    await crashChecks();
  } catch (error) {
    check(`threw: ${(error as Error).message}`, false);
  }
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.check}`);
  app.exit(results.every((r) => r.ok) ? 0 : 1);
});
