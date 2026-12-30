// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for the image grid's keyboard shortcuts on /images, with three images: Ctrl/Cmd+A selects all,
 * Escape clears the selection, and Delete or Backspace with a selection opens the delete confirmation, whose
 * Cancel keeps every image. With nothing selected, Delete opens nothing. Then the confirmation deletes: one image
 * checked in the list view (Delete works while its checkbox has focus), then the two left after Ctrl/Cmd+A.
 *
 * Serial: the tests share the three images, and the last two delete them. No route stubs.
 */
import { test, expect, type Page } from './helpers/fixtures';
import { resetUserData } from './helpers/data';
import { expectLibraryCount, goToImages, trackConsoleErrors, importFiles } from './helpers/page-helpers';
import { FIXTURES } from './helpers/test-image';

test.beforeAll(async () => {
  await resetUserData();
});

// ImageGrid's confirmation texts (components/ImageGrid/ImageGrid.tsx)
const SINGLE_DELETE = 'Delete this image? It moves to Recently deleted, where you can restore it for 30 days.';
const bulkDelete = (n: number) =>
  `Delete ${n} selected images? They move to Recently deleted, where you can restore them for 30 days.`;

function imageCards(page: Page) {
  return page.locator('.MuiCard-root').filter({ has: page.locator('img[src*="/api/v1/images/"]') });
}

async function switchView(page: Page, view: 'Grid view' | 'List view'): Promise<void> {
  const button = page.getByRole('button', { name: view });
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
}

async function openWithThreeImages(page: Page): Promise<void> {
  await goToImages(page);
  await expect(imageCards(page)).toHaveCount(3, { timeout: 10_000 });
}

test.describe.serial('Keyboard shortcuts', () => {
  test('KS1: Import 3 test images', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await importFiles(page, [FIXTURES.png, FIXTURES.jpeg, FIXTURES.landscape]);
    await expectLibraryCount(page, 3);
    assertNoErrors();
  });

  test('KS2: Ctrl/Cmd+A selects every image', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await openWithThreeImages(page);

    await imageCards(page).first().click();
    await page.keyboard.press('ControlOrMeta+a');
    await expect(page.getByRole('button', { name: 'Delete 3 selected' })).toBeVisible();
    await expect(imageCards(page).getByRole('checkbox', { checked: true })).toHaveCount(3);
    assertNoErrors();
  });

  test('KS3: Escape clears the selection', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await openWithThreeImages(page);

    await imageCards(page).first().click();
    await page.keyboard.press('ControlOrMeta+a');
    await expect(page.getByRole('button', { name: 'Delete 3 selected' })).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: /^Delete \d+ selected$/ })).toHaveCount(0);
    await expect(imageCards(page).getByRole('checkbox', { checked: true })).toHaveCount(0);
    assertNoErrors();
  });

  for (const key of ['Delete', 'Backspace']) {
    test(`KS4-${key}: ${key} with a selection asks to confirm, and Cancel keeps the image`, async ({ page }) => {
      const assertNoErrors = trackConsoleErrors(page);
      await openWithThreeImages(page);

      await imageCards(page).first().click();
      await page.keyboard.press(key);
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('heading', { name: 'Delete Image', exact: true })).toBeVisible();
      await expect(dialog).toContainText(SINGLE_DELETE);

      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toBeHidden();
      await expectLibraryCount(page, 3);
      assertNoErrors();
    });
  }

  test('KS5: Delete with nothing selected opens nothing', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await openWithThreeImages(page);

    await page.getByRole('heading', { name: 'Images', level: 1 }).click();
    await page.keyboard.press('Delete');
    // A modal dialog would block this click with its backdrop, so selecting a card proves none opened
    await imageCards(page).first().click({ timeout: 5_000 });
    await expect(page.getByRole('button', { name: 'Delete 1 selected' })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expectLibraryCount(page, 3);
    assertNoErrors();
  });

  test('KS6: In the list view, Delete with a checked checkbox focused deletes that image', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await openWithThreeImages(page);
    await switchView(page, 'List view');

    const checkbox = page.getByRole('checkbox', { name: 'Select test-photo.jpg' });
    await checkbox.check();
    await expect(checkbox).toBeFocused();
    await page.keyboard.press('Delete');
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Delete Image', exact: true })).toBeVisible();
    await expect(dialog).toContainText(SINGLE_DELETE);

    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByText('Image deleted', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expectLibraryCount(page, 2);
    await expect(page.getByRole('cell', { name: 'test-photo.jpg' })).toHaveCount(0);
    assertNoErrors();
  });

  test('KS7: Ctrl/Cmd+A then Delete deletes every selected image', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await switchView(page, 'Grid view');
    await expect(imageCards(page)).toHaveCount(2, { timeout: 10_000 });

    await imageCards(page).first().click();
    await page.keyboard.press('ControlOrMeta+a');
    await expect(page.getByRole('button', { name: 'Delete 2 selected' })).toBeVisible();
    await page.keyboard.press('Delete');
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Delete Images', exact: true })).toBeVisible();
    await expect(dialog).toContainText(bulkDelete(2));

    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByText('Deleted 2 images', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expectLibraryCount(page, 0);
    // The deleted images leave the selection
    await expect(page.getByRole('button', { name: /^Delete \d+ selected$/ })).toHaveCount(0);
    assertNoErrors();
  });
});
