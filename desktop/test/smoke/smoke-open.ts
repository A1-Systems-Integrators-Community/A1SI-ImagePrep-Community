// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Part of `npm run smoke:engine`: the app as `main.ts` starts it, given an exported library by the system: as it starts, by
 * macOS's `open-file`, by a second start of the app, and while it is locked. Run with no `--step`, it makes a throwaway app
 * folder and starts this file again with one. The system's dialogs are answered for the person, and what they said is
 * checked. Needs `npm run build`, the engine and the UI.
 */
import './quiet';
import { app, BrowserWindow, dialog } from 'electron';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { holdSingleInstance } from '../../src/instance';
import { Profiles } from '../../src/profiles';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const flag = (name: string) => {
  const found = process.argv.find((arg) => arg.startsWith(`--${name}=`));
  return found?.slice(name.length + 3) ?? '';
};
const report = flag('step');
const second = flag('second');
/** Outside the app's own, where no library may go. */
const folder = flag('folder');
const library = path.join(folder, 'Holiday 2026.imageprep');
const PASSWORD = 'quiet harbor morning';
const check = (name: string, ok: boolean, info?: unknown) =>
  appendFileSync(
    report,
    `${ok ? 'PASS' : 'FAIL'} ${name}${ok || info === undefined ? '' : ` (${JSON.stringify(info)})`}\n`,
  );

async function until(what: string, look: () => unknown): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    // There may be no window yet, which throws
    if (await (async () => look())().catch(() => false)) return;
    await sleep(100);
  }
  throw new Error(`timed out: ${what}`);
}

const run = <T>(js: string) =>
  BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(js, true) as Promise<T>;
const shows = (text: string) =>
  run<boolean>(`document.body.innerText.includes(${JSON.stringify(text)})`);
const press = (label: string) =>
  run(
    `[...document.querySelectorAll('button, [role=button]')].find((b) => b.textContent.trim() === ${JSON.stringify(label)}).click(); 0`,
  );
const fetchJson = (route: string, body: object) =>
  run<{ session?: { token: string } }>(
    `fetch('/api/v1/local/${route}/', { method: 'POST', headers: { 'Content-Type': 'application/json',
       Authorization: 'Bearer ' + sessionStorage['imageprep.session'] }, body: ${JSON.stringify(JSON.stringify(body))} })
       .then((r) => r.json())`,
  );

/** What the system's dialogs asked, and what is answered. */
const asked: Electron.MessageBoxOptions[] = [];
let answer = 'Cancel';
const given = (file: string) =>
  app.emit('open-file', { preventDefault: () => {} }, file) as unknown as void;

async function steps(): Promise<void> {
  dialog.showMessageBox = (async (_window: unknown, options: Electron.MessageBoxOptions) => {
    asked.push(options);
    const response = Math.max(0, options.buttons?.indexOf(answer) ?? 0);
    return { response, checkboxChecked: false };
  }) as unknown as typeof dialog.showMessageBox;
  dialog.showSaveDialog = (async () => ({
    canceled: false,
    filePath: library,
  })) as unknown as typeof dialog.showSaveDialog;

  await until('the setup screen', () => shows('Set up ImagePrep'));
  await sleep(500);
  check('a file the app was started with waits while it is set up', asked.length === 0, asked);
  const made = await fetchJson('setup', { password_protected: false });
  await run(
    `sessionStorage['imageprep.session'] = ${JSON.stringify(made.session?.token)}; location.reload(); 0`,
  );
  await until('its question', () => asked.length === 1);
  check(
    'then is said to be gone, for it is',
    asked[0]!.message === 'The library was not opened' &&
      asked[0]!.detail!.startsWith('File: Gone.imageprep\n'),
    asked[0],
  );

  // A library of its own to open: exported by the menu's command, as a person would
  const context = `{ sessionToken: sessionStorage['imageprep.session'], organizationId: '1' }`;
  const exported = await run<{ kind: string }>(`window.imageprepShell.exportLibrary(${context})`);
  check('a library is exported', exported.kind === 'exported' && existsSync(library), exported);

  await sleep(2100); // the quiet after a file that was not opened
  given(library);
  await until('the question', () => asked.length === 2);
  const [, question] = asked;
  check(
    'macOS’s own word brings the question, with Cancel the answer unless Import is pressed',
    question!.message === 'Import this library?' &&
      question!.detail!.startsWith('File: Holiday 2026.imageprep\n') &&
      question!.defaultId === 0 &&
      question!.cancelId === 0 &&
      question!.buttons!.join() === 'Cancel,Import' &&
      question!.detail!.includes(folder.slice(-30)),
    question,
  );
  await sleep(500);
  check('a Cancel leaves the page as it was', !(await shows('Import library')));

  await sleep(2000);
  answer = 'Import';
  const other = spawn(process.execPath, [
    __filename,
    `--second=${app.getPath('userData')}`,
    `--open=${library}`,
  ]);
  const status = new Promise((resolve) => other.on('exit', resolve));
  await until('the question of the second start', () => asked.length === 3);
  check('a second start hands its file to the first, and ends', (await status) === 3);
  await until('the result', () => shows('Library imported'));
  check('Import imports it, and the page says what came of it', true);
  check('without its name or place', !(await shows('Holiday 2026')) && !(await shows(folder)));
  await press('Close');

  await fetchJson('password', { new_password: PASSWORD });
  await run(`location.reload(); 0`);
  await until('the app with a password', () => shows('Lock'));
  await press('Lock');
  await until('the lock screen', () => shows('ImagePrep is locked'));
  given(library);
  await sleep(1500);
  check('one that comes while it is locked asks nothing', asked.length === 3, asked.slice(3));
  answer = 'Cancel';
  await run(`document.querySelector('input[type=password]').focus(); 0`);
  await BrowserWindow.getAllWindows()[0]!.webContents.insertText(PASSWORD);
  await press('Unlock');
  await until('the question after the lock', () => asked.length === 4);
  check('until it is unlocked', true);
  app.quit();
}

/** The parent: no window of its own. */
async function watch(): Promise<number> {
  const userData = mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-open-'));
  const profile = new Profiles(userData, path.join(userData, 'data')).create('Anna');
  if (!('id' in profile)) throw new Error('no profile');
  const file = path.join(userData, 'report.txt');
  const outside = mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-libraries-'));
  const child = spawn(
    process.execPath,
    [
      __filename,
      `--user-data-dir=${userData}`,
      '--use-mock-keychain',
      `--step=${file}`,
      `--folder=${outside}`,
      `--profile=${profile.id}`,
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );
  const code = await new Promise((resolve) => child.on('exit', resolve));
  const said = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  console.log(said);
  for (const made of [userData, outside])
    rmSync(made, { recursive: true, force: true, maxRetries: 5 });
  return code === 0 && said.split('\n').length === 10 && !said.includes('FAIL') ? 0 : 1;
}

if (second) {
  app.setPath('userData', second);
  const start = { window: () => undefined, open: flag('open'), heard: () => {} };
  app.exit(holdSingleInstance(app, start) ? 0 : 3);
} else if (report) {
  setTimeout(() => app.exit(2), 90_000);
  // The app itself, as `electron .` runs it
  createRequire(__filename)(path.resolve(__dirname, '../../../dist/main.js'));
  // As macOS says it to an app it starts for a file: before anything is ready
  given(path.join(folder, 'Gone.imageprep'));
  app
    .whenReady()
    .then(steps)
    .catch((error: Error) => {
      check(`threw: ${error.message}`, false, asked);
      app.exit(1);
    });
} else {
  void app.whenReady().then(async () => app.exit(await watch().catch(() => 1)));
}
