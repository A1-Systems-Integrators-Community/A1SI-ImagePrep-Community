// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** Part of `npm run smoke`: the profile picker and the Terms in real windows, driven by their own links and forms. */
import './quiet';
import { app, BrowserWindow } from 'electron';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { offlineSwitches } from '../../src/policy/offline';
import { Profiles } from '../../src/profiles';
import { showProfiles } from '../../src/profiles-window';
import { showTerms } from '../../src/terms-window';

const results: { check: string; ok: boolean }[] = [];
const check = (name: string, ok: boolean) => results.push({ check: name, ok });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (condition: () => boolean, ms = 5000) => {
  for (let waited = 0; waited < ms && !condition(); waited += 50) await sleep(50);
  return condition();
};

/** The picker in its own window, by its own links and forms: no script, no preload, nothing leaves it. */
async function profileChecks(): Promise<void> {
  const userData = mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-profiles-'));
  const profiles = new Profiles(userData, path.join(userData, 'data'));
  const asked: string[] = [];
  let sure = false;
  const pick = () => {
    const before = new Set(BrowserWindow.getAllWindows());
    const picker = showProfiles(profiles, {
      dialogs: {
        confirmDelete: async (name) => {
          asked.push(name);
          return sure;
        },
      },
    });
    const window = BrowserWindow.getAllWindows().find((each) => !before.has(each))!;
    const page = <T>(js: string) => window.webContents.executeJavaScript(js, true) as Promise<T>;
    const says = async (text: string) => {
      for (let i = 0; i < 100; i += 1) {
        const body = await page<string>('document.body?.innerText ?? ""').catch(() => '');
        if (body.includes(text)) return true;
        await sleep(50);
      }
      return false;
    };
    const submit = (form: string, name: string) =>
      page(
        `(() => { const form = document.querySelector('form[action$="${form}"]:last-of-type');
          form.elements.name.value = ${JSON.stringify(name)}; form.requestSubmit(); })()`,
      );
    return { picker, window, page, says, submit };
  };

  const first = pick();
  check('the picker shows the first library', await first.says('Main'));
  check(
    'with no bridge and no script of its own',
    await first.page<boolean>(
      `typeof window.imageprepShell === 'undefined' && document.scripts.length === 0`,
    ),
  );
  await first.submit('create', 'Main');
  check('a name that is taken is said so', await first.says('of that name already'));
  await first.submit('create', 'Anna & <b>Bo</b>');
  const made = await first.picker.answer;
  check('a new profile is made by the form, and opened', !!made && !!profiles.dataDir(made));
  first.picker.close();

  const second = pick();
  check('and is listed by its name, as text', await second.says('Anna & <b>Bo</b>'));
  await second.submit('rename', 'Home');
  check('renaming shows the new name', await second.says('Home'));
  const remove = () => second.page(`document.querySelector('a.delete').click()`);
  await remove();
  await until(() => asked.length === 1);
  await sleep(200);
  check('deleting asks first, and Cancel keeps it', !!profiles.dataDir(made!));
  sure = true;
  await remove();
  check('then removes it', await until(() => profiles.dataDir(made!) === null));
  await second.page(`location.href = 'https://example.com/'; 0`).catch(() => 0);
  await sleep(200);
  check('the picker goes nowhere else', second.window.webContents.getURL().startsWith('data:'));
  await second.page(`document.querySelector('a.open').click()`);
  check('its link opens a profile', (await second.picker.answer) === 'main');
  second.picker.close();

  const third = pick();
  third.window.close();
  check('closing it chooses none', (await third.picker.answer) === null);
}

/** The licence window is the same kind of page (Linux shows it at the first launch). */
const WORDS = { title: 'Licence', lead: 'Read it.', continue: 'Go on', quit: 'Leave' };
async function termsChecks(): Promise<void> {
  for (const [link, answer] of [
    ['continue', 'continue'],
    ['quit', 'quit'],
  ] as const) {
    const before = new Set(BrowserWindow.getAllWindows());
    const terms = showTerms('The <b>licence</b>', WORDS);
    const window = BrowserWindow.getAllWindows().find((each) => !before.has(each))!;
    const click = `document.getElementById('${link}')?.click(); document.body?.innerText ?? ''`;
    let text = '';
    for (let i = 0; i < 100 && !text.includes('<b>'); i += 1) {
      text = (await window.webContents.executeJavaScript(click, true).catch(() => '')) as string;
      await sleep(50);
    }
    const given = await Promise.race([terms.answer, sleep(3000)]);
    check(`the licence window answers "${answer}"`, given === answer);
    terms.close();
  }
}

app.enableSandbox();
for (const [name, value] of offlineSwitches(false)) app.commandLine.appendSwitch(name, value);
app.setPath('userData', mkdtempSync(path.join(tmpdir(), 'imageprep-smoke-')));
app.on('window-all-closed', () => {});
setTimeout(() => {
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.check}`);
  console.log('FAIL timed out');
  app.exit(2);
}, 40000);

app.whenReady().then(async () => {
  try {
    await profileChecks();
    await termsChecks();
  } catch (error) {
    check(`threw: ${(error as Error).message}`, false);
  }
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.check}`);
  app.exit(results.length > 0 && results.every((r) => r.ok) ? 0 : 1);
});
