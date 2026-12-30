// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The local account and the launch gate.
 *
 * AU1 to AU6 own the stack's account: they reset it, set it up through the UI with and without a password, lock,
 * unlock, recover, change and remove the password and let it auto-lock. Serial: AU3 to AU6 use AU2's account.
 * `afterAll` puts back the account without a password that every other spec signs in to.
 *
 * LG1 to LG4 prove what is refused: the API without the launch token, a foreign Origin or Host, a plain browser; and
 * that no token reaches a URL, a cookie or localStorage. No route stubs.
 */
import * as http from 'node:http';
import { test, expect, type Page } from './helpers/fixtures';
import { ACCOUNT_NAME, openAccount, resetAccount } from './helpers/account';
import { apiUrl, launchFetch, localRequest } from './helpers/api';
import { resetUserData } from './helpers/data';
import { LAUNCH_HEADER, launchToken } from './helpers/launch';
import { goToImages, importFiles, waitReady } from './helpers/page-helpers';
import { STACK } from './helpers/stack';
import { FIXTURES } from './helpers/test-image';

// Throwaway phrases for a throwaway account; no secret.
const FIRST_PHRASE = 'quiet harbor morning';
const SECOND_PHRASE = 'amber river crossing';
const THIRD_PHRASE = 'copper lantern evening';

const RECOVERY_SHAPE = /^[0-9A-Z]{4}(-[0-9A-Z]{4}){5}$/;

function heading(page: Page, name: string) {
  return page.getByRole('heading', { name, level: 1 });
}

async function lockFromMenu(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Lock' }).click();
  await expect(heading(page, 'ImagePrep is locked')).toBeVisible();
}

async function unlock(page: Page, phrase: string): Promise<void> {
  await page.getByLabel('Password', { exact: true }).fill(phrase);
  await page.getByRole('button', { name: 'Unlock' }).click();
}

/** Read the code on screen, then confirm it is saved. */
async function saveRecoveryCode(page: Page): Promise<string> {
  const shown = page.getByRole('status', { name: 'Recovery code' });
  await expect(shown).toHaveText(RECOVERY_SHAPE);
  const code = await shown.innerText();
  const proceed = page.getByRole('button', { name: 'Continue' });
  await expect(proceed).toBeDisabled();
  await page.getByRole('checkbox', { name: 'I have saved my recovery code' }).check();
  await proceed.click();
  return code;
}

test.describe.serial('Local account', () => {
  // The password account AU2 makes, and the code and phrase it has by now.
  let phrase = FIRST_PHRASE;
  let recoveryCode = '';

  test.afterAll(async () => {
    await openAccount();
  });

  test('AU1: first run without a password asks for the choice and opens the page that was asked for', async ({
    page,
  }) => {
    resetAccount();
    await page.goto('/images');
    await expect(heading(page, 'Set up ImagePrep')).toBeVisible();
    await expect(page.getByText('privacy screen, not encryption')).toBeVisible();

    await page.getByRole('button', { name: 'Create' }).click();
    await expect(page.getByText('Choose one.')).toBeVisible();

    await page.getByRole('radio', { name: 'No password' }).check();
    await page.getByRole('button', { name: 'Create' }).click();
    await expect(heading(page, 'Images')).toBeVisible();
    await expect(page).toHaveURL(/\/images$/);

    await expect(page.getByRole('button', { name: 'Settings' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Lock' })).toHaveCount(0);
  });

  test('AU2: first run with a password shows the recovery code once; a reload stays signed in', async ({ page }) => {
    resetAccount();
    await page.goto('/');
    await page.getByLabel('Your name (optional)').fill(ACCOUNT_NAME);
    await page.getByRole('radio', { name: 'Use a password' }).check();
    await page.getByLabel('Password', { exact: true }).fill(phrase);
    await page.getByLabel('Confirm password').fill(phrase);
    await page.getByRole('button', { name: 'Create' }).click();

    recoveryCode = await saveRecoveryCode(page);
    await expect(heading(page, 'Images')).toBeVisible();

    await page.reload();
    await expect(heading(page, 'Images')).toBeVisible();
    await expect(page.getByRole('status', { name: 'Recovery code' })).toHaveCount(0);
  });

  test('AU3: Lock shows the lock screen; a wrong password is refused and the right one opens', async ({ page }) => {
    await page.goto('/batches');
    await unlock(page, phrase);
    await expect(heading(page, 'Batches')).toBeVisible();

    await lockFromMenu(page);
    // The address stays, so unlocking returns to the page.
    await expect(page).toHaveURL(/\/batches$/);
    await unlock(page, THIRD_PHRASE);
    await expect(page.getByText('That password isn’t right.')).toBeVisible();
    await unlock(page, phrase);
    await expect(heading(page, 'Batches')).toBeVisible();
  });

  test('AU4: the recovery code sets a new password and is replaced', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Forgot your password?' }).click();
    await expect(heading(page, 'Reset your password')).toBeVisible();
    await page.getByLabel('Recovery code').fill(recoveryCode.toLowerCase());
    await page.getByLabel('New password', { exact: true }).fill(SECOND_PHRASE);
    await page.getByLabel('Confirm new password').fill(SECOND_PHRASE);
    await page.getByRole('button', { name: 'Reset password' }).click();

    const next = await saveRecoveryCode(page);
    expect(next === recoveryCode, 'a new recovery code').toBe(false);
    recoveryCode = next;
    await expect(heading(page, 'Images')).toBeVisible();

    await lockFromMenu(page);
    await unlock(page, phrase);
    await expect(page.getByText('That password isn’t right.')).toBeVisible();
    phrase = SECOND_PHRASE;
    await unlock(page, phrase);
    await expect(heading(page, 'Images')).toBeVisible();
  });

  test('AU5: a session ended elsewhere, and 15 minutes without input, both lock', async ({ page }) => {
    await page.clock.install();
    await page.goto('/');
    await unlock(page, phrase);
    await expect(heading(page, 'Images')).toBeVisible();

    // Real input is reported to the API.
    const reported = page.waitForResponse((res) => res.url().endsWith('/api/v1/local/activity/'));
    await page.keyboard.press('Shift');
    expect((await reported).status()).toBe(204);

    // Another sign-in locks, which ends every session: the next page request is refused.
    const other = await localRequest('unlock/', { password: phrase });
    const session = (other.body?.session as { token: string }).token;
    expect((await localRequest('lock/', {}, session)).status).toBe(204);
    // A page that asks the API something: Images is where the app already is
    await page.getByRole('listitem').getByRole('button', { name: 'Batches', exact: true }).click();
    await expect(heading(page, 'ImagePrep is locked')).toBeVisible();

    // Unlocking returns to the page that was asked for
    await unlock(page, phrase);
    await expect(heading(page, 'Batches')).toBeVisible();
    await page.clock.fastForward('16:00');
    await expect(heading(page, 'ImagePrep is locked')).toBeVisible();
  });

  test('AU6: security settings change the password, make a new code, remove it and set it again', async ({ page }) => {
    await page.goto('/images');
    await unlock(page, phrase);
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    const dialog = page.getByRole('dialog');

    await page.getByRole('button', { name: 'Change password' }).click();
    await dialog.getByLabel('Current password').fill(phrase);
    await dialog.getByLabel('New password', { exact: true }).fill(THIRD_PHRASE);
    await dialog.getByLabel('Confirm new password').fill(THIRD_PHRASE);
    await dialog.getByRole('button', { name: 'Change password' }).click();
    await expect(page.getByText('Password changed')).toBeVisible();
    phrase = THIRD_PHRASE;

    await page.getByRole('button', { name: 'New recovery code' }).click();
    await dialog.getByLabel('Current password').fill(phrase);
    await dialog.getByRole('button', { name: 'Make a new code' }).click();
    const next = await saveRecoveryCode(page);
    expect(next === recoveryCode, 'a new recovery code').toBe(false);

    await page.getByRole('button', { name: 'Remove password' }).click();
    await dialog.getByLabel('Current password').fill(phrase);
    await dialog.getByRole('button', { name: 'Remove password' }).click();
    await expect(page.getByRole('button', { name: 'Set a password' })).toBeVisible();

    await page.getByRole('button', { name: 'Set a password' }).click();
    await dialog.getByLabel('New password', { exact: true }).fill(phrase);
    await dialog.getByLabel('Confirm new password').fill(phrase);
    await dialog.getByRole('button', { name: 'Set password' }).click();
    await saveRecoveryCode(page);
    await expect(page.getByRole('button', { name: 'Lock now' })).toBeVisible();
  });
});

/** A request with headers `fetch` won't let a caller set (Host, Origin); resolves to the status. */
function rawStatus(url: string, headers: Record<string, string>): Promise<number> {
  const { hostname, port, pathname } = new URL(url);
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname, port, path: pathname, headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    // The message of a request error names no header.
    req.on('error', (err) => reject(new Error(`request failed: ${err.message}`)));
    req.end();
  });
}

test.describe('Launch gate', () => {
  test('LG1: the API refuses a direct request without the launch token', async () => {
    for (const path of ['/health/', '/api/v1/local/status/', '/api/v1/images/', '/nothing']) {
      const res = await fetch(`${STACK.backendUrl}${path}`);
      expect(res.status, path).toBe(403);
      expect(await res.json(), path).toEqual({ code: 'launch_refused' });
    }
    // The control: the same request with it.
    expect((await launchFetch(`${STACK.backendUrl}/api/v1/local/status/`)).status).toBe(200);
  });

  test('LG2: a foreign Origin or Host is refused even with the token', async () => {
    const url = apiUrl('/api/v1/local/status/');
    const token = { [LAUNCH_HEADER]: launchToken() };
    expect(await rawStatus(url, { ...token, Origin: STACK.frontendUrl })).toBe(200);
    expect(await rawStatus(url, { ...token, Origin: 'http://evil.example' })).toBe(403);
    expect(await rawStatus(url, { ...token, Origin: 'null' })).toBe(403);
    expect(await rawStatus(url, { ...token, Host: 'evil.example' })).toBe(403);
  });

  test('LG3: a plain browser is told to open the desktop app', async ({ browser }) => {
    // No `addLaunchToken`: the Vite dev server never adds it.
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.goto(STACK.frontendUrl);
      await expect(heading(page, 'Open ImagePrep from the desktop app')).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test('LG4: no token in a URL, a cookie or localStorage', async ({ page, context }) => {
    await resetUserData();
    const urls: string[] = [];
    context.on('request', (req) => urls.push(req.url()));

    await goToImages(page);
    await importFiles(page, [FIXTURES.jpeg]);
    await page.goto('/images');
    await waitReady(page);

    const session = await page.evaluate(() => sessionStorage.getItem('imageprep.session'));
    expect(session !== null && session.length > 0, 'the session is in sessionStorage').toBe(true);
    // Booleans only: a failed assertion must not print a token.
    const secrets = [session as string, launchToken()];
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.some((url) => secrets.some((s) => url.includes(s))), 'a token in a URL').toBe(false);
    expect((await context.cookies()).map((c) => c.name), 'cookies').toEqual([]);
    const stored = await page.evaluate(() => Object.entries({ ...localStorage }));
    expect(
      stored.some(([, value]) => secrets.some((s) => String(value).includes(s))),
      'a token in localStorage',
    ).toBe(false);
    expect(stored.map(([key]) => key).filter((key) => key !== 'imageprep_color_scheme')).toEqual([]);
    await resetUserData();
  });
});
