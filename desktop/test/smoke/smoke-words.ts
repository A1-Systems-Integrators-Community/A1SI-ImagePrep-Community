// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Part of `npm run smoke:engine`: every word the window shows, from its first moment, while the engine is late, slow,
 * killed, frozen, held up by another or not to be started at all. The app may say what it is doing; it may never say that
 * something is wrong when it is about to be right. Real shell, real engine, built UI.
 */
import './quiet';
import { app, ipcMain, session } from 'electron';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { shellModule } from '../../src/modules.generated';
import type { Dialogs } from '../../src/bridge/handlers';
import * as devConfig from '../../src/dev/dev-config';
import { offlineSwitches } from '../../src/policy/offline';
import { registerAppScheme, startShell, type Shell, type ShellOptions } from '../../src/shell';
import type { SidecarCommand } from '../../src/sidecar/command';

const repo = path.resolve(__dirname, '../../../..');
const posix = process.platform !== 'win32';
const results: boolean[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ` (${detail})`}`);
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** What no window may say while the app is on its way to working. */
const FALSE_ALARM =
  /be reached|isn.t answering|not answer|not ready|could not be opened|went wrong|didn.t work|failed|try again|error/i;

// Runs in every page before its own code, beside the shell's preload: tells main each text the page shows, however short.
const RECORDER = `const { ipcRenderer } = require('electron');
let last = '';
const tell = () => {
  const text = (document.body?.innerText ?? '').replace(/\\s+/g, ' ').trim();
  if (text !== last) ipcRenderer.send('words', (last = text));
};
new MutationObserver(tell).observe(document, { subtree: true, childList: true, characterData: true });`;

let words: string[] = [];
ipcMain.on('words', (_event, text: string) => words.push(text));

const crashes: string[] = [];
const dialogs = new Proxy({} as Dialogs, {
  get: (_target, name) => (message: unknown) => {
    if (name === 'engineFailed') crashes.push(String(message));
    return new Promise<never>(() => {});
  },
});

const secrets = { SECRET_KEY: randomBytes(48).toString('base64url') };
const newLibrary = () => mkdtempSync(path.join(tmpdir(), 'imageprep-words-'));
const engineOn = (dataDir: string): SidecarCommand =>
  devConfig.devPaths(repo, process.platform, dataDir).command;

function open(
  dataDir: string,
  command = engineOn(dataDir),
  engine: ShellOptions['engine'] = {},
): Shell {
  words = [];
  return startShell(
    {
      mode: 'desktop',
      uiRoot: path.join(repo, 'frontend', 'dist'),
      dataDir,
      installDir: path.join(dataDir, 'shared'),
      appFolder: dataDir,
      sidecar: command,
      secrets,
    },
    { devTools: false, dialogs, module: shellModule, engine },
  );
}

async function close(shell: Shell): Promise<void> {
  await shell.stop();
  shell.window.destroy();
}

async function says(text: string, ms = 20_000): Promise<boolean> {
  for (let i = 0; i < ms / 20; i += 1) {
    if (words.some((said) => said.includes(text))) return true;
    await sleep(20);
  }
  return false;
}

const calm = (name: string) => {
  const alarm = words.find((said) => FALSE_ALARM.test(said));
  check(`${name}: no false alarm in ${words.length} screens`, words.length > 0 && !alarm, alarm);
};

const run = <T>(shell: Shell, js: string) =>
  shell.window.webContents.executeJavaScript(js) as Promise<T>;
const setUp = (shell: Shell) =>
  run(
    shell,
    `fetch('/api/v1/local/setup/', { method: 'POST', headers: { 'Content-Type': 'application/json' },
       body: JSON.stringify({ password_protected: false }) }).then((r) => r.json())
       .then((made) => sessionStorage.setItem('imageprep.session', made.session.token))`,
  );

async function starts(library: string): Promise<void> {
  let shell = open(library);
  check('a first start asks to be set up', await says('Set up ImagePrep'));
  calm('a first start');
  await setUp(shell);
  await close(shell);

  // The shell and its engine ended with no chance to tidy up, as in a power cut
  shell = open(library);
  await says('Library');
  const left = shell.supervisor.pid!;
  const stopped = shell.stop();
  process.kill(left, 'SIGKILL');
  await stopped;
  shell.window.destroy();
  shell = open(library);
  check('a start after a power cut opens the library', await says('Library'));
  calm('a start after a power cut');
  await close(shell);

  if (!posix) return;
  const { executable, args } = engineOn(library);
  const late = ['-c', 'sleep 3; exec "$0" "$@"', executable, ...args];
  shell = open(library, { executable: '/bin/sh', args: late });
  check('a slow start says that the library is being opened', await says('Opening your library…'));
  check('and opens it', await says('Library'));
  calm('a slow start');
  await close(shell);
}

async function anotherOnItsWayOut(library: string): Promise<void> {
  const { executable } = engineOn(library);
  const hold = `const { DatabaseSync } = require('node:sqlite');
    const held = new DatabaseSync(process.argv[1]); held.exec('begin exclusive'); console.log('held');
    setTimeout(() => process.exit(), 2500);`;
  const holder = spawn(executable, ['-e', hold, path.join(library, 'library.lock')]);
  await new Promise((resolve) => holder.stdout.once('data', resolve));
  const shell = open(library);
  check('started while the last one is closing, it waits', await says('finish closing'));
  check('and opens the library', await says('Library'));
  calm('a start while the last one is closing');
  await close(shell);
}

async function enginesLost(library: string): Promise<void> {
  const shell = open(library, engineOn(library), {
    watchMs: 250,
    busyAfter: 2,
    goneAfter: 16,
  });
  await says('Library');
  await sleep(500);
  words = [];
  await run(shell, `window.__same = true; window.__token = sessionStorage['imageprep.session']; 0`);
  const list = `fetch('/api/v1/images/', { headers: {
      Authorization: 'Bearer ' + sessionStorage['imageprep.session'], 'X-Organization-Id': '1' } }).then((r) => r.status)`;

  for (const round of ['once', 'twice']) {
    const pid = shell.supervisor.pid!;
    process.kill(pid, 'SIGKILL');
    const asked = run<number>(shell, list);
    check(`killed ${round}, the engine answers what was asked meanwhile`, (await asked) === 200);
    check('by another engine', shell.supervisor.pid !== pid);
  }
  check(
    'and the page is the same one, still signed in',
    await run(shell, `window.__same && window.__token === sessionStorage['imageprep.session']`),
  );

  if (posix) {
    const pid = shell.supervisor.pid!;
    process.kill(pid, 'SIGSTOP');
    const asked = run<number>(shell, list);
    check('frozen, it is said to be busy', await says('ImagePrep is busy', 15_000));
    check('and replaced, and what was asked is answered', (await asked) === 200);
    check('by another engine too', shell.supervisor.pid !== pid);
  }
  await sleep(300);
  calm('three engines lost');
  await close(shell);
}

/** With a password: a lost engine asks for nothing, and Lock locks although there is no engine to tell. */
async function locksWithoutOne(library: string): Promise<void> {
  const shell = open(library);
  await says('Library');
  const token = `sessionStorage['imageprep.session']`;
  const post = (route: string, body: object) =>
    run<number>(
      shell,
      `fetch('/api/v1/local/${route}/', { method: 'POST', headers: { 'Content-Type': 'application/json',
         Authorization: 'Bearer ' + ${token} }, body: ${JSON.stringify(JSON.stringify(body))} }).then((r) => r.status)`,
    );
  check(
    'a password is set',
    (await post('password', { new_password: 'quiet harbor morning' })) === 200,
  );
  const before = await run<string>(shell, token);
  shell.window.webContents.reload();
  await sleep(1500);
  words = [];
  process.kill(shell.supervisor.pid!, 'SIGKILL');
  await shell.supervisor.ready();
  await sleep(300);
  check('a lost engine locks nobody out', (await run<string>(shell, token)) === before);

  // None at all any more: the engine is stopped for good
  await shell.supervisor.stop();
  words = [];
  await run(
    shell,
    `[...document.querySelectorAll('[role=button]')].find((b) => b.textContent.trim() === 'Lock')?.click(); 0`,
  );
  check('Lock locks the screen with no engine there', await says('ImagePrep is locked', 1000));
  check('and forgets the session', (await run<string | null>(shell, `${token} ?? null`)) === null);
  await close(shell);
}

async function neverStarts(library: string): Promise<void> {
  const nothing: SidecarCommand = { executable: process.execPath, args: ['--version'] };
  const shell = open(library, nothing, { restartDelayMs: 50 });
  for (let i = 0; i < 300 && crashes.length === 0; i += 1) await sleep(100);
  check(
    'an engine that cannot start is said so once, by the system’s dialog',
    crashes.length === 1,
  );
  check('and the page says only that the library is not open', await says('is not open'));
  calm('an engine that cannot start');
  await close(shell);
}

registerAppScheme();
app.enableSandbox();
for (const [name, value] of offlineSwitches(false)) app.commandLine.appendSwitch(name, value);
app.setPath('userData', mkdtempSync(path.join(tmpdir(), 'imageprep-words-app-')));
app.on('window-all-closed', () => {});
setTimeout(() => {
  console.log('FAIL out of time');
  app.exit(2);
}, 120_000);

void app.whenReady().then(async () => {
  const library = newLibrary();
  const recorder = path.join(newLibrary(), 'recorder.js');
  writeFileSync(recorder, RECORDER);
  session.defaultSession.registerPreloadScript({ type: 'frame', filePath: recorder });
  try {
    await starts(library);
    await anotherOnItsWayOut(library);
    await enginesLost(library);
    await locksWithoutOne(library);
    await neverStarts(newLibrary());
  } catch (error) {
    check(`threw: ${(error as Error).message}`, false);
  }
  app.exit(results.length > 0 && results.every(Boolean) ? 0 : 1);
});
