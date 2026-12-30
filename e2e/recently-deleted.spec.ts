// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E test for Recently deleted: an image deleted from the grid is listed there with the date it is erased, and Restore
 * puts it back in the library. No route stubs. The deleted list also holds what earlier specs deleted (the purge takes
 * it after 30 days), newest import first, so this spec's image is the first of its name.
 */
import { test, expect } from './helpers/fixtures';
import { resetUserData, importImageViaApi } from './helpers/data';
import { expectLibraryCount, goToImages, trackConsoleErrors } from './helpers/page-helpers';
import { FIXTURES } from './helpers/test-image';

test.beforeAll(async () => {
  await resetUserData();
  await importImageViaApi(FIXTURES.png);
});

test.afterAll(async () => {
  await resetUserData();
});

test('a deleted image comes back from Recently deleted', async ({ page }) => {
  const assertNoErrors = trackConsoleErrors(page);
  await goToImages(page);
  await expectLibraryCount(page, 1);
  await page.locator('.MuiCard-root').first().click();
  await page.keyboard.press('Delete');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expectLibraryCount(page, 0);

  await page.getByRole('button', { name: 'Recently deleted' }).click();
  await expect(page).toHaveURL(/\/deleted$/);
  const images = page.getByRole('region', { name: 'Deleted images' });
  const row = images.getByRole('listitem').filter({ hasText: 'test-image.png' }).first();
  await expect(row).toContainText('Erased on');
  await row.getByRole('button', { name: /^Restore / }).click();
  await expect(page.getByText('Image restored', { exact: true })).toBeVisible();

  await goToImages(page);
  await expectLibraryCount(page, 1);
  assertNoErrors();
});
