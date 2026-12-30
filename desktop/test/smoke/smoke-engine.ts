// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * `npm run smoke:engine`: the shell's own code in a real Electron against the real TypeScript engine and the built UI,
 * driven by clicks, with only the native dialogs faked: import, download, export, restore a backup, a folder import
 * cancelled and run again, restore with a database the engine cannot open, the crash dialog.
 * Needs `make engine-node engine-build`, `npm --prefix frontend run build` and a display. Exits 1 on any failure.
 * `-- --dev` runs it as `make desktop-dev` does instead: the UI from a Vite dev server already running on 127.0.0.1:3005.
 */
import './quiet';
import { app } from 'electron';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Dialogs } from '../../src/bridge/handlers';
import { engineBusy } from '../../src/bridge/main-call';
import { sendCommand, type Command } from '../../src/commands';
import * as devConfig from '../../src/dev/dev-config';
import { shellModule } from '../../src/modules.generated';
import { offlineSwitches } from '../../src/policy/offline';
import { registerAppScheme, startShell, type Shell, type ShellConfig } from '../../src/shell';
import { nodeSidecar } from '../../src/sidecar/command';
import { ownChecks } from './own-checks';

const repo = path.resolve(__dirname, '../../../..');
const dev = process.argv.includes('--dev');
const origin = dev ? devConfig.DEV_UI_ORIGIN : 'app://imageprep';
const fixtures = path.join(repo, 'engine', 'conformance', 'fixtures');
const results: { check: string; ok: boolean }[] = [];
const check = (name: string, ok: boolean) => {
  results.push({ check: name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(condition: () => unknown, what: string, ms = 30000): Promise<void> {
  for (let i = 0; i < ms / 100; i += 1) {
    if (await condition()) return;
    await sleep(100);
  }
  throw new Error(`timed out: ${what}`);
}

const work = mkdtempSync(path.join(tmpdir(), 'imageprep-engine-smoke-'));
const dataDir = path.join(work, 'data');
const saveFolder = mkdtempSync(path.join(work, 'save-'));
const pictures = mkdtempSync(path.join(work, 'pictures-'));
const picture = (name: string) => {
  const target = path.join(pictures, name);
  copyFileSync(path.join(fixtures, name), target);
  return target;
};

// One profile's secrets across restarts, as the shell's keychain file gives them.
const secrets = { SECRET_KEY: randomBytes(48).toString('base64url') };

let picked: string[] = [];
let pickedFolder: string | null = null;
let pickedFile: string | null = null;
let asked = 0;
const notices: boolean[] = [];
/** What the window's mark on the taskbar was set to. */
const marks: number[] = [];
const crashes: string[] = [];
let offered = 0;
const dialogs: Dialogs = {
  pickImages: async () => picked,
  pickFolder: async () => pickedFolder,
  // A module's own check names it
  pickFile: async () => pickedFile,
  confirmDrop: async () => true,
  pickExportTarget: async () => path.join(saveFolder, 'library.imageprep'),
  pickLibraryFile: async () => null,
  pickSaveTarget: async (suggested) => {
    asked += 1;
    return path.join(saveFolder, suggested);
  },
  pickBackup: async (folder) => {
    const newest = readdirSync(folder)
      .filter((name) => name.startsWith('imageprep-'))
      .sort()
      .at(-1);
    return newest ? path.join(folder, newest) : null;
  },
  confirmRestore: async () => true,
  restoreDone: async (restored) => void notices.push(restored),
  pageFailed: async () => 'reload',
  pageStuck: async () => 'wait',
  confirmLibrary: async () => false,
  openFailed: async () => {},
  engineFailed: async (message, canRestore) => {
    crashes.push(message);
    // The first offer of a restore is taken; every other dialog is left open.
    if (canRestore && offered++ === 0) return 'restore';
    return new Promise<never>(() => {});
  },
};

const config = (): ShellConfig => {
  const paths = devConfig.devPaths(repo);
  const common = {
    dataDir,
    appFolder: dataDir,
    installDir: path.join(work, 'shared'),
    sidecar: nodeSidecar(paths.command.executable, path.join(repo, devConfig.ENGINE_SCRIPT), [
      '--data-dir',
      dataDir,
    ]),
    secrets,
  };
  if (!dev) return { mode: 'desktop', uiRoot: path.join(repo, 'frontend', 'dist'), ...common };
  return {
    mode: 'dev',
    uiOrigin: devConfig.DEV_UI_ORIGIN,
    navigation: devConfig.DEV_NAVIGATION,
    requestOrigins: devConfig.DEV_REQUEST_ORIGINS,
    ...common,
  };
};

const run = <T>(shell: Shell, js: string): Promise<T> =>
  shell.window.webContents.executeJavaScript(js) as Promise<T>;

/** Clicks the button or menu item with this accessible name once it is there. */
async function click(shell: Shell, name: string): Promise<void> {
  const js = `(() => {
    const found = [...document.querySelectorAll('button, [role="button"], [role="menuitem"]')].find(
      (e) => !e.disabled && (e.getAttribute('aria-label') ?? e.textContent).trim() === ${JSON.stringify(name)});
    found?.click();
    return !!found;
  })()`;
  await until(() => run<boolean>(shell, js).catch(() => false), `the button ${name}`);
}

/** The menu bar's command, sent as main does once the page is up (Settings is in the sidebar once the app is). */
async function menu(shell: Shell, command: Command): Promise<void> {
  await click(shell, 'Settings');
  await click(shell, 'Close');
  await sleep(300);
  sendCommand(shell.window, [shell.origin], command);
}

const sees = (shell: Shell, text: string) =>
  until(
    () =>
      run<boolean>(shell, `document.body.innerText.includes(${JSON.stringify(text)})`).catch(
        () => false,
      ),
    `the text ${text}`,
  );

async function open(shell: Shell, route: string): Promise<void> {
  await shell.window.loadURL(`${origin}${route}`).catch(() => undefined);
}

/** An API call from the page with a fresh session (the profile has no password), as the UI makes its own. */
function api<T>(shell: Shell, method: string, route: string, body?: unknown): Promise<T> {
  return run<T>(
    shell,
    `(async () => {
      const unlocked = await (await fetch('/api/v1/local/unlock/', { method: 'POST' })).json();
      window.smokeToken = unlocked.session.token;
      const answer = await fetch(${JSON.stringify(route)}, {
        method: ${JSON.stringify(method)},
        headers: { Authorization: 'Bearer ' + window.smokeToken, 'X-Organization-Id': '1',
          'Content-Type': 'application/json' },
        body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))},
      });
      return answer.status === 204 ? null : answer.json();
    })()`,
  );
}

/** The bridge, called as the page calls it, with a fresh session. */
function bridge<T>(shell: Shell, name: string, options: Record<string, string>): Promise<T> {
  return run<T>(
    shell,
    `(async () => {
      const unlocked = await (await fetch('/api/v1/local/unlock/', { method: 'POST' })).json();
      return window.imageprepShell[${JSON.stringify(name)}]({
        sessionToken: unlocked.session.token, organizationId: '1', ...${JSON.stringify(options)} });
    })()`,
  );
}

const images = async (shell: Shell) =>
  (await api<{ results: { id: string; filename: string }[] }>(shell, 'GET', '/api/v1/images/'))
    .results;

async function importThroughUi(shell: Shell, files: string[], count: string): Promise<void> {
  picked = files;
  await open(shell, '/images');
  await click(shell, 'Import images…');
  await sees(shell, count);
  await click(shell, 'Close');
}

/** How many pictures the library holds. */
const total = async (shell: Shell) =>
  (await api<{ count: number }>(shell, 'GET', '/api/v1/images/?include_count=true')).count;

const panel = (shell: Shell) =>
  run<string>(
    shell,
    `document.querySelector('[aria-label="Import and export progress"]')?.textContent ?? ''`,
  );

/** A picture and a folder dropped onto the window, as the OS delivers a drop: imported by path, not uploaded. */
async function droppedImport(shell: Shell): Promise<void> {
  const folder = path.join(work, 'dropped');
  mkdirSync(folder);
  copyFileSync(
    path.join(fixtures, 'gradient_icc_adobergb.jpg'),
    path.join(folder, 'wide-gamut.jpg'),
  );
  const before = await total(shell);
  await open(shell, '/images');
  await sees(shell, 'Import images…');
  const debug = shell.window.webContents.debugger;
  debug.attach('1.3');
  const data = {
    items: [],
    files: [picture('test-square.png'), folder],
    dragOperationsMask: 1,
  };
  const drag = async (type: string) => {
    await debug.sendCommand('Input.dispatchDragEvent', { type, x: 640, y: 430, data });
    await sleep(300);
  };
  await drag('dragEnter');
  await sees(shell, 'Drop to add to your library');
  await drag('dragOver');
  await drag('drop');
  debug.detach();
  await sees(shell, 'Imported 2 images.');
  check(
    'a file and a folder dropped on the window are imported',
    (await total(shell)) === before + 2,
  );
  await click(shell, 'Close');
}

/** A folder big enough to be watched: it shows how far it is, stays in view on another page, and stops on Cancel. */
async function cancelledImport(shell: Shell): Promise<void> {
  const files = 150;
  const folder = path.join(work, 'many');
  mkdirSync(folder);
  const bytes = readFileSync(path.join(fixtures, 'gradient.png'));
  for (let i = 0; i < files; i += 1) {
    // bytes after the last chunk make each a different picture
    writeFileSync(path.join(folder, `p${i}.png`), Buffer.concat([bytes, Buffer.from(`${i}`)]));
  }
  pickedFolder = folder;
  const before = await total(shell);
  await open(shell, '/images');
  await menu(shell, 'import-folder');
  await until(
    async () => new RegExp(`([2-9]|\\d\\d+) of ${files} files`).test(await panel(shell)),
    'the progress of the folder import',
  );
  check('a folder import shows how far it is', true);
  await click(shell, 'Batches');
  await sleep(300);
  check(
    'and is still shown, with its Cancel, on another page',
    (await panel(shell)).includes(`of ${files} files`),
  );
  await click(shell, 'Cancel');
  await sees(shell, 'Import cancelled.');
  const kept = await run<string>(shell, `document.querySelector('[role="alert"]').textContent`);
  const count = Number(/(\d+) images? (was|were) imported/.exec(kept)?.[1]);
  check(
    'Cancel stops it, says how many were imported, and the library holds that many more',
    count > 0 && count < files && (await total(shell)) === before + count,
  );
  check('and the progress has gone', (await panel(shell)) === '');
  check(
    'on the taskbar and the Dock too, where it was as far',
    marks.some((value) => value > 0) && marks.at(-1) === -1,
  );
  await click(shell, 'Close');

  await click(shell, 'Images');
  await menu(shell, 'import-folder');
  await until(
    () =>
      run<boolean>(
        shell,
        `document.body.innerText.includes('identical to a picture in this folder')`,
      ),
    'the second import',
    90000,
  );
  check(
    'run again, it skips what is there and finishes the job',
    (await total(shell)) === before + files,
  );
  await click(shell, 'Close');
}

async function scenario(): Promise<void> {
  const shell = startShell(config(), { devTools: false, dialogs, module: shellModule });
  const mark = shell.window.setProgressBar.bind(shell.window);
  shell.window.setProgressBar = (value) => {
    marks.push(value);
    mark(value);
  };
  await until(() => shell.supervisor.session, 'the engine');
  await until(
    () =>
      run<boolean>(shell, `location.href.startsWith(${JSON.stringify(origin)})`).catch(() => false),
    'the UI',
  );
  // With nothing navigated by this test. (What the window says on the way there is `smoke-words.ts`.)
  await sees(shell, 'Set up ImagePrep');
  check('the first screen of a new profile is the setup screen', true);
  if (process.platform !== 'win32') {
    const open = execFileSync('lsof', ['-nP', '-p', String(shell.supervisor.pid)], {
      stdio: ['ignore', 'pipe', 'ignore'],
    }).toString();
    // The private socket is in the list, so a network one would be
    check(
      'the engine has its private socket open and no network socket at all',
      open.includes(shell.supervisor.session!.socketPath) && !/\sIPv[46]\s/.test(open),
    );
  }
  // The queue's own nightly purge is queued at every start and is nobody's work
  await until(
    async () => (await engineBusy(shell.supervisor.session)) === false,
    'the engine to say it has no work',
  );
  check('a new profile’s engine has no work to wait for', true);
  await run(
    shell,
    `fetch('/api/v1/local/setup/', { method: 'POST', headers: { 'Content-Type': 'application/json' },
       body: JSON.stringify({ password_protected: false }) }).then((r) => r.status)`,
  );

  const first = picture('test-photo.jpg');
  await importThroughUi(shell, [first, picture('gradient.png')], 'Imported 2 images.');
  check('import through the UI and the bridge', true);

  const list = await images(shell);
  const photo = list.find((image) => image.filename === 'test-photo.jpg')!;
  await open(shell, `/images/${photo.id}`);
  await click(shell, 'Download options');
  await click(shell, 'Download Original');
  const saved = path.join(saveFolder, 'test-photo.jpg');
  await until(() => existsSync(saved), 'the downloaded file');
  check(
    'the UI downloads the original to disk, byte for byte',
    readFileSync(saved).equals(readFileSync(first)),
  );

  const before = asked;
  const nothing = await bridge<{ kind: string; status?: number }>(shell, 'download', {
    kind: 'variants',
    id: photo.id,
  });
  check(
    'a download with nothing to give is a 404 with no dialog',
    nothing.kind === 'error' && nothing.status === 404 && asked === before,
  );

  const batch = await api<{ id: string }>(shell, 'POST', '/api/v1/batches/', { name: 'smoke' });
  await api(shell, 'POST', `/api/v1/batches/${batch.id}/images/`, {
    image_ids: list.map((image) => image.id),
  });
  const zipped = await bridge<{ kind: string; bytes: number }>(shell, 'download', {
    kind: 'batch',
    id: batch.id,
  });
  const zipName = readdirSync(saveFolder).find((name) => name.endsWith('.zip'));
  const zip = zipName ? readFileSync(path.join(saveFolder, zipName)) : Buffer.alloc(0);
  check(
    'a batch ZIP streams to disk whole',
    zipped.kind === 'saved' &&
      zip.length === zipped.bytes &&
      zip.subarray(0, 2).toString() === 'PK' &&
      zip.includes(Buffer.from('PK\u0005\u0006', 'latin1')),
  );
  check('and no partial file is left', !readdirSync(saveFolder).some((n) => n.endsWith('.part')));

  await open(shell, '/images');
  await menu(shell, 'export-library');
  await sees(shell, 'Library exported');
  check('export through the UI', existsSync(path.join(saveFolder, 'library.imageprep')));

  // A restart takes the start backup: the library with two images.
  await shell.supervisor.stop();
  shell.supervisor.start();
  await until(() => shell.supervisor.session, 'the engine again');
  await sleep(1000);
  await importThroughUi(shell, [picture('exif_no_gps.jpg')], 'Imported 1 image.');
  check('a third image after the backup', (await images(shell)).length === 3);

  const pid = shell.supervisor.pid;
  await open(shell, '/images');
  await menu(shell, 'restore-backup');
  await until(() => notices.length === 1, 'the restore');
  check('the restore succeeded', notices[0] === true);
  await until(() => shell.supervisor.session && shell.supervisor.pid !== pid, 'a new sidecar');
  await sleep(1000);
  check('and after the restart the library is the backup’s', (await images(shell)).length === 2);
  check(
    'the replaced database is kept',
    readdirSync(path.join(dataDir, 'backups')).some((n) => n.startsWith('before-restore-')),
  );

  // A whole folder: nested pictures, one the library already has, a file that is none, and a link out of it.
  pickedFolder = path.join(work, 'folder');
  mkdirSync(path.join(pickedFolder, 'one', 'two'), { recursive: true });
  copyFileSync(path.join(fixtures, 'exif_no_gps.jpg'), path.join(pickedFolder, 'one', 'new.jpg'));
  copyFileSync(
    path.join(fixtures, 'gradient.png'),
    path.join(pickedFolder, 'one', 'two', 'again.png'),
  );
  writeFileSync(path.join(pickedFolder, 'notes.txt'), 'not a picture');
  symlinkSync(pictures, path.join(pickedFolder, 'away'), 'junction');
  await open(shell, '/images');
  await menu(shell, 'import-folder');
  await sees(shell, 'Imported 1 image.');
  await sees(shell, '1 image was skipped as identical to a picture in this folder.');
  await sees(shell, '1 file of another kind');
  await sees(shell, '1 link');
  check('a folder imports through the UI, without following its link', true);
  check('the new picture is in the library once', (await images(shell)).length === 3);
  await click(shell, 'Close');

  await droppedImport(shell);

  await ownChecks()?.onEngine({
    check,
    run: (js) => run(shell, js),
    pick: (file) => (pickedFile = file),
    fixtures,
  });

  await cancelledImport(shell);

  // What the tray asks: the real engine, by the main token, with the scoring of all those still queued
  check(
    'and the engine says work is still queued',
    (await engineBusy(shell.supervisor.session)) === true,
  );

  // A database the engine cannot open: the crash dialog restores the newest backup with the engine stopped. The session
  // of the page ends with the restore, so what came back is read from the files.
  await shell.stop();
  shell.window.destroy();
  const database = path.join(dataDir, 'imageprep.sqlite3');
  writeFileSync(database, Buffer.alloc(8192, 3));
  const second = startShell(config(), { devTools: false, dialogs, module: shellModule });
  await until(() => second.supervisor.session, 'the engine after the offline restore');
  check('the crash dialog said the database is damaged', crashes[0]!.includes('damaged'));
  check(
    'the database is a database again, and the damaged bytes are kept',
    readFileSync(database).subarray(0, 15).toString() === 'SQLite format 3' &&
      readdirSync(path.join(dataDir, 'backups')).some((n) => n.startsWith('damaged-')),
  );

  // Another engine holds the library and keeps it: this one waits, then refuses (exit 4), and the dialog says why.
  await second.stop();
  second.window.destroy();
  const held = new DatabaseSync(path.join(dataDir, 'library.lock'));
  held.exec('begin exclusive');
  const third = startShell(config(), { devTools: false, dialogs, module: shellModule });
  await until(() => crashes.length === 2, 'the crash dialog', 90_000);
  check(
    'the crash dialog says another copy holds the library',
    crashes[1]!.includes('another copy'),
  );
  held.close();
  await third.stop();
  third.window.destroy();
}

registerAppScheme();
app.enableSandbox();
for (const [name, value] of offlineSwitches(dev)) app.commandLine.appendSwitch(name, value);
app.setPath('userData', mkdtempSync(path.join(tmpdir(), 'imageprep-engine-smoke-profile-')));
app.on('window-all-closed', () => {});
setTimeout(() => app.exit(2), 300000);

app.whenReady().then(async () => {
  try {
    await scenario();
  } catch (error) {
    check(`threw: ${(error as Error).message}`, false);
  }
  app.exit(results.length > 0 && results.every((r) => r.ok) ? 0 : 1);
});
