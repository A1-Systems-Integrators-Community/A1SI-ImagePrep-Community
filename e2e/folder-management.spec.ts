// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for folders on /images: create, open (breadcrumbs, empty state) and leave, the card's context menu
 * (rename, duplicate as "<name> (copy)", delete), and selecting every folder for a bulk delete. Moving an image
 * into a folder by drag is image-grid-interactions IG-DD.
 *
 * Serial: the tests share the folders they create. No route stubs.
 */
import { test, expect, type Page } from './helpers/fixtures';
import { resetUserData } from './helpers/data';
import { goToImages, trackConsoleErrors } from './helpers/page-helpers';

test.beforeAll(async () => {
  await resetUserData();
});

function folderCard(page: Page, name: string) {
  return page.locator('.MuiCard-root').filter({ has: page.getByText(name, { exact: true }) });
}

async function createFolder(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'New Folder' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'New Folder' })).toBeVisible();
  await dialog.getByLabel('Folder Name').fill(name);
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(dialog).toBeHidden({ timeout: 10_000 });
  await expect(folderCard(page, name)).toBeVisible({ timeout: 10_000 });
}

async function openMenu(page: Page, name: string): Promise<void> {
  await folderCard(page, name).click({ button: 'right' });
  await expect(page.getByRole('menu')).toBeVisible();
}

test.describe.serial('Folder management', () => {
  const ts = Date.now();
  const FOLDER = `E2E-Folder-${ts}`;
  const RENAMED = `E2E-Renamed-${ts}`;
  const COPY = `${RENAMED} (copy)`;

  test('FM1: New Folder creates a folder card', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await createFolder(page, FOLDER);
    assertNoErrors();
  });

  test('FM2: Opening a folder shows its breadcrumb and empty state; the Images crumb leads back', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);

    await folderCard(page, FOLDER).dblclick();
    // FolderBreadcrumbs: an unlabelled MUI Breadcrumbs nav, "Images" then the folder
    const crumbs = page.locator('nav.MuiBreadcrumbs-root');
    await expect(crumbs.getByRole('listitem')).toHaveText(['Images', FOLDER], { timeout: 10_000 });
    await expect(page.getByText('This folder is empty')).toBeVisible();
    await expect(page.getByText('0 images', { exact: true })).toBeVisible();

    await crumbs.getByText('Images', { exact: true }).click();
    await expect(page.getByText('0 images in your library', { exact: true })).toBeVisible();
    await expect(folderCard(page, FOLDER)).toBeVisible();
    assertNoErrors();
  });

  test('FM3: The context menu offers Rename, Duplicate and Delete', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await openMenu(page, FOLDER);

    await expect(page.getByRole('menuitem')).toHaveText(['Rename', 'Duplicate', 'Delete']);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toBeHidden();
    assertNoErrors();
  });

  test('FM4: Rename replaces the folder name', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await openMenu(page, FOLDER);
    await page.getByRole('menuitem', { name: 'Rename' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Rename Folder', exact: true })).toBeVisible();
    const nameInput = dialog.getByLabel('Folder name', { exact: true });
    await expect(nameInput).toHaveValue(FOLDER);
    await nameInput.fill(RENAMED);
    await dialog.getByRole('button', { name: 'Rename' }).click();

    await expect(page.getByText('Folder renamed')).toBeVisible({ timeout: 10_000 });
    await expect(folderCard(page, RENAMED)).toBeVisible();
    await expect(folderCard(page, FOLDER)).toHaveCount(0);
    assertNoErrors();
  });

  test('FM5: Duplicate adds "<name> (copy)"', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await openMenu(page, RENAMED);
    await page.getByRole('menuitem', { name: 'Duplicate' }).click();

    await expect(page.getByText('Folder duplicated')).toBeVisible({ timeout: 10_000 });
    await expect(folderCard(page, COPY)).toBeVisible();
    await expect(folderCard(page, RENAMED)).toBeVisible();
    assertNoErrors();
  });

  test('FM6: Delete removes only that folder', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await openMenu(page, COPY);
    await page.getByRole('menuitem', { name: 'Delete' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(
      'Delete this folder and all its contents? Images will be moved to the root level.',
    );
    await dialog.getByRole('button', { name: 'Delete' }).click();

    await expect(page.getByText('Folder deleted')).toBeVisible({ timeout: 10_000 });
    await expect(folderCard(page, COPY)).toHaveCount(0);
    await expect(folderCard(page, RENAMED)).toBeVisible();
    assertNoErrors();
  });

  test('FM7: Select Folders and bulk delete remove every folder', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await createFolder(page, `E2E-Bulk-A-${ts}`);
    await createFolder(page, `E2E-Bulk-B-${ts}`);

    await page.getByRole('button', { name: 'Select Folders (3)' }).click();
    await page.getByRole('button', { name: 'Delete 3 folder(s)' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Delete Folders' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Delete' }).click();

    await expect(page.getByText('Deleted 3 folder(s)')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.MuiCard-root')).toHaveCount(0);
    assertNoErrors();
  });
});
