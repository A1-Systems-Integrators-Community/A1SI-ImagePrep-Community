// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for the Settings dialog (the sidebar's Settings button): the account's name, the security section of an
 * account without a password, and the Light, Dark and System colour schemes (the page background follows each, and
 * the choice survives a reload).
 *
 * The password flows are auth.spec.ts, which owns the account while it runs. No route stubs.
 */
import { test, expect, type Locator, type Page } from './helpers/fixtures';
import { ACCOUNT_NAME } from './helpers/account';
import { resetUserData } from './helpers/data';
import { trackConsoleErrors, waitReady } from './helpers/page-helpers';

test.beforeAll(async () => {
  await resetUserData();
});

// The macOS theme's window colours (frontend/src/theme/palettes.ts). The theme follows the platform, so the suite
// pins it with the development-only override, whatever machine or user agent it runs with.
const LIGHT_BG = 'rgb(245, 245, 247)';
const DARK_BG = 'rgb(30, 30, 32)';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('imageprep_dev_platform', 'macos'));
});

/** The Images page, then Settings opened from the sidebar. */
async function openSettings(page: Page): Promise<Locator> {
  await page.goto('/images');
  await waitReady(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe('Settings', () => {
  test('PS1: Shows the account name and, without a password, offers to set one', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    const dialog = await openSettings(page);

    // The value sits right after its label
    await expect(dialog.getByText('Name', { exact: true }).locator('xpath=following-sibling::*[1]')).toHaveText(
      ACCOUNT_NAME,
    );
    await expect(dialog.getByRole('heading', { name: 'Security' })).toBeVisible();
    await expect(dialog).toContainText('privacy screen, not encryption');
    await expect(page.getByRole('button', { name: 'Set a password' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Lock now' })).toHaveCount(0);
    // Without a password there is nothing to lock behind, and no account menu to open
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Lock' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'User menu' })).toHaveCount(0);
    assertNoErrors();
  });

  test('PS2: Dark and Light switch the page background, and the choice survives a reload', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await page.emulateMedia({ colorScheme: 'light' });
    await openSettings(page);
    const body = page.locator('body');

    await page.getByRole('button', { name: 'Dark' }).click();
    await expect(page.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true');
    await expect(body).toHaveCSS('background-color', DARK_BG);
    await page.reload();
    await expect(body).toHaveCSS('background-color', DARK_BG);

    await openSettings(page);
    await page.getByRole('button', { name: 'Light' }).click();
    await expect(body).toHaveCSS('background-color', LIGHT_BG);
    assertNoErrors();
  });

  test('PS3: System follows the browser preference', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await openSettings(page);
    const body = page.locator('body');

    await page.getByRole('button', { name: 'System' }).click();
    await expect(page.getByRole('button', { name: 'System' })).toHaveAttribute('aria-pressed', 'true');
    await expect(body).toHaveCSS('background-color', DARK_BG);

    await page.emulateMedia({ colorScheme: 'light' });
    await expect(body).toHaveCSS('background-color', LIGHT_BG);
    assertNoErrors();
  });
});
