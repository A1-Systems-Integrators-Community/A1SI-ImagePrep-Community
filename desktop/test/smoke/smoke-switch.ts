// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Part of `npm run smoke:engine`: the app as `main.ts` starts it, switching profiles by its own menu and picker, and
 * opened again after an error nobody caught, each across a real relaunch. Run with no `--step`, it makes a throwaway app folder with two profiles, starts the app on the first
 * and waits for the word of the last: each start of the app (this file again, with `--step`) loads the built `main.js`
 * and does its part by the arguments `main.ts` gave the relaunch. Needs `npm run build`, the engine and the UI.
 */
import './quiet';
import { app, BrowserWindow, dialog, Menu } from 'electron';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { APP_NAME } from '../../src/branding';
import { Profiles } from '../../src/profiles';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const flag = (name: string) => {
  const found = process.argv.find((arg) => arg.startsWith(`--${name}=`));
  return found?.slice(name.length + 3) ?? '';
};
const report = flag('step');
const say = (line: string) => appendFileSync(report, `${line}\n`);

async function until<T>(what: string, look: () => T | Promise<T>): Promise<NonNullable<T>> {
  for (let i = 0; i < 300; i += 1) {
    const found = await Promise.resolve(look()).catch(() => null);
    if (found) return found as NonNullable<T>;
    await sleep(100);
  }
  throw new Error(`timed out: ${what}`);
}

const pageOf =
  (window: BrowserWindow | undefined) =>
  <T>(js: string) =>
    window?.webContents.executeJavaScript(js, true) as Promise<T>;
const only = () => BrowserWindow.getAllWindows()[0];
/** The app's own first screen: a profile never opened before asks to be set up. */
const appShown = () =>
  until('the app', () =>
    pageOf(only())<boolean>(`document.body.innerText.includes('Set up ImagePrep')`),
  );
const switchItem = () =>
  Menu.getApplicationMenu()
    ?.items.find((item) => item.label === 'File')
    ?.submenu?.items.find((item) => item.label.startsWith('Switch Profile'));

/** An error nobody catches, with the answer to its dialog given for the person. */
function mistake(choice: 'Open It Again' | 'Quit'): void {
  let asked = 0;
  dialog.showMessageBoxSync = ((options: Electron.MessageBoxSyncOptions) => {
    asked += 1;
    say(`${options.message} ${asked}`);
    return options.buttons?.indexOf(choice) ?? -1;
  }) as typeof dialog.showMessageBoxSync;
  for (let i = 0; i < 2; i += 1)
    setTimeout(() => {
      throw new Error('a mistake made for the test');
    }, 0);
}

async function step(): Promise<void> {
  if (readFileSync(report, { encoding: 'utf8', flag: 'a+' }).includes('has to close')) {
    await appShown();
    say(`5 opened ${switchItem()?.label}`);
    mistake('Quit');
    return;
  }
  if (!process.argv.includes('--choose-profile')) {
    await appShown();
    say(`1 opened ${switchItem()?.label}`);
    switchItem()?.click();
    return; // the app relaunches itself
  }
  const picker = pageOf(await until('the picker', only));
  await until('its list', () => picker<boolean>(`document.body.innerText.includes('Bo')`));
  say('2 picker');
  void picker(
    `[...document.querySelectorAll('a.open')].find((a) => a.innerText.includes('Bo')).click()`,
  );
  await appShown();
  say(`3 opened ${switchItem()?.label}`);
  // Not waited for: the engine is stopped first, then the app starts once more
  mistake('Open It Again');
}

/** The parent: no window of its own. */
async function watch(): Promise<number> {
  const userData = mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-switch-'));
  const profiles = new Profiles(userData, path.join(userData, 'data'));
  const first = profiles.create('Anna');
  const second = profiles.create('Bo');
  if (!('id' in first) || !('id' in second)) throw new Error('no profiles');
  const file = path.join(userData, 'report.txt');
  const child = spawn(
    process.execPath,
    [
      __filename,
      `--user-data-dir=${userData}`,
      '--use-mock-keychain',
      `--step=${file}`,
      `--profile=${first.id}`,
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );
  child.on('error', (error) => console.error(error.message));
  const read = () => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : []);
  for (let i = 0; i < 700 && read().length < 6 && !read().at(-1)?.startsWith('threw'); i += 1)
    await sleep(100);
  const said = read();
  // It names its data folder, which is this run's own
  const noEngine = () =>
    process.platform === 'win32' ||
    spawnSync('pgrep', ['-f', `sidecar.mjs --data-dir ${userData}`]).status === 1;
  const checks: [string, boolean][] = [
    [
      'the app opens the profile it is started with, named in its menu',
      said[0] === '1 opened Switch Profile (Anna)…',
    ],
    ['Switch Profile starts the app again, in the picker', said[1] === '2 picker'],
    ['which opens the other profile', said[2] === '3 opened Switch Profile (Bo)…'],
    ['an error nobody caught is said once', said[3] === `${APP_NAME} has to close 1`],
    ['and the app opens again, in the same profile', said[4] === '5 opened Switch Profile (Bo)…'],
    ['or quits', said[5] === `${APP_NAME} has to close 1` && said.length === 6],
    ['with no engine left behind', await until('the engine to end', noEngine).catch(() => false)],
    [
      'each with a library of its own',
      [first.id, second.id].every((id) =>
        existsSync(path.join(userData, 'profiles', id, 'imageprep.sqlite3')),
      ),
    ],
  ];
  for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (checks.some(([, ok]) => !ok)) console.log(`INFO said: ${said.join(' | ')}`);
  await sleep(3000); // the last one is quitting
  rmSync(userData, { recursive: true, force: true, maxRetries: 5 });
  return checks.every(([, ok]) => ok) ? 0 : 1;
}

if (report) {
  setTimeout(() => app.exit(2), 60000);
  // The app itself, as `electron .` runs it
  createRequire(__filename)(path.resolve(__dirname, '../../../dist/main.js'));
  app
    .whenReady()
    .then(step)
    .catch((error: Error) => {
      say(`threw: ${error.message}`);
      app.exit(1);
    });
} else {
  void app.whenReady().then(async () => app.exit(await watch().catch(() => 1)));
}
