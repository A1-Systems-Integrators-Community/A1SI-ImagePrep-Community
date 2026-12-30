// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for batches:
 * - /batches: the empty state, the Create New Batch dialog (Cancel creates nothing), the card's menu (rename,
 *   duplicate as "<name> (copy)", delete; deleting keeps you on /batches), the list view;
 * - a batch's page: empty (nothing to process), then adding library images through the picker, their signed
 *   thumbnails, opening one and going back to the batch, and removing one (it stays in the library).
 *
 * Processing options and jobs are processing-lifecycle.spec.ts; platform presets are platform-presets.spec.ts.
 * Serial: the tests share one batch and three images. No route stubs.
 */
import { test, expect, type Page } from './helpers/fixtures';
import {
  addImagesToBatch,
  expectLibraryCount,
  goToImages,
  trackConsoleErrors,
  importFiles,
  waitReady,
} from './helpers/page-helpers';
import { FIXTURES } from './helpers/test-image';
import { resetUserData } from './helpers/data';

test.beforeAll(async () => {
  await resetUserData();
});

async function goToBatches(page: Page): Promise<void> {
  await page.goto('/batches');
  await waitReady(page);
  await expect(page.getByRole('heading', { name: 'Batches', level: 1 })).toBeVisible();
}

function batchCard(page: Page, name: string) {
  return page.locator('.MuiCard-root').filter({ has: page.getByText(name, { exact: true }) });
}

async function openBatchMenu(page: Page, name: string): Promise<void> {
  await batchCard(page, name).getByRole('button', { name: 'Batch actions' }).click();
  await expect(page.getByRole('menu')).toBeVisible();
}

test.describe.serial('Batches', () => {
  const ts = Date.now();
  const BATCH = `E2E-Batch-${ts}`;
  const RENAMED = `E2E-BatchRenamed-${ts}`;
  // The backend names a duplicate "<name> (copy)" (jobs-api routes/batches.ts)
  const COPY = `${RENAMED} (copy)`;
  let batchId = '';

  test('BT1: No batches yet; Cancel in the create dialog creates nothing', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToBatches(page);
    await expect(page.getByText('No batches yet')).toBeVisible();

    await page.getByRole('button', { name: 'Create Batch' }).first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Create New Batch' })).toBeVisible();
    await dialog.getByLabel('Batch Name').fill(BATCH);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText('No batches yet')).toBeVisible();
    assertNoErrors();
  });

  test('BT2: Creating a batch opens it, empty, with nothing to process', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToBatches(page);
    await page.getByRole('button', { name: 'Create Batch' }).first().click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Batch Name').fill(BATCH);
    await dialog.getByRole('button', { name: 'Create' }).click();

    await expect(page).toHaveURL(/\/batches\/[0-9a-f-]{36}$/, { timeout: 10_000 });
    batchId = page.url().split('/').pop() ?? '';
    await expect(page.getByRole('heading', { name: BATCH, level: 1 })).toBeVisible();
    await expect(page.getByText('0 images', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'No images to process' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Add Images' })).toBeEnabled();
    assertNoErrors();
  });

  test('BT3: The batch card shows its image count and a menu of Rename, Duplicate, Delete', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToBatches(page);

    await expect(batchCard(page, BATCH)).toContainText('0 images');
    await openBatchMenu(page, BATCH);
    await expect(page.getByRole('menuitem')).toHaveText(['Rename', 'Duplicate', 'Delete']);
    await page.keyboard.press('Escape');
    assertNoErrors();
  });

  test('BT4: Rename replaces the batch name', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToBatches(page);
    await openBatchMenu(page, BATCH);
    await page.getByRole('menuitem', { name: 'Rename' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Rename Batch' })).toBeVisible();
    await expect(dialog.getByLabel('Batch Name')).toHaveValue(BATCH);
    await dialog.getByLabel('Batch Name').fill(RENAMED);
    await dialog.getByRole('button', { name: /^(Save|Rename)$/ }).click();

    await expect(page.getByText('Batch renamed')).toBeVisible({ timeout: 10_000 });
    await expect(batchCard(page, RENAMED)).toBeVisible();
    await expect(batchCard(page, BATCH)).toHaveCount(0);
    assertNoErrors();
  });

  test('BT5: Duplicate adds "<name> (copy)"; deleting the copy keeps the original and stays on /batches', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToBatches(page);
    await openBatchMenu(page, RENAMED);
    await page.getByRole('menuitem', { name: 'Duplicate' }).click();
    await expect(page.getByText(`Batch duplicated as "${COPY}"`)).toBeVisible({ timeout: 10_000 });
    await expect(batchCard(page, COPY)).toHaveCount(1);

    await openBatchMenu(page, COPY);
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect(page.getByText('Batch deleted')).toBeVisible({ timeout: 10_000 });
    await expect(page).toHaveURL(/\/batches$/);
    await expect(batchCard(page, COPY)).toHaveCount(0);
    await expect(batchCard(page, RENAMED)).toHaveCount(1);
    assertNoErrors();
  });

  test('BT6: List view shows the batch as a row, with its name linking to it and the row opening it', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToBatches(page);
    await page.getByRole('button', { name: 'List view' }).click();
    await expect(page.getByRole('button', { name: 'List view' })).toHaveAttribute('aria-pressed', 'true');

    // The row is not a button: it holds the "Download options" and "Batch actions" buttons, and the name is its link
    const row = page.locator('.MuiCardContent-root').filter({ has: page.getByRole('link', { name: RENAMED, exact: true }) });
    await expect(row.getByRole('button')).toHaveCount(2);
    await expect(row.getByRole('button', { name: 'Download options' })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Batch actions' })).toBeVisible();
    await expect(page.getByRole('link', { name: RENAMED, exact: true })).toHaveAttribute('href', `/batches/${batchId}`);

    // A click anywhere else on the row opens the batch too
    await row.getByText('0 images', { exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/batches/${batchId}$`));
    assertNoErrors();
  });

  test('BT7: Adding two library images through the picker', async ({ page }) => {
    test.setTimeout(90_000);
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await importFiles(page, [FIXTURES.jpeg, FIXTURES.png, FIXTURES.landscape]);
    await expectLibraryCount(page, 3);

    await page.goto(`/batches/${batchId}`);
    await waitReady(page);
    await addImagesToBatch(page, 2);
    await expect(page.getByText('2 images', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Process All (2 images)' })).toBeEnabled();
    assertNoErrors();
  });

  test('BT8: Batch thumbnails are signed, load, and open the image within the batch', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    const fileErrors: string[] = [];
    page.on('response', (res) => {
      if (res.url().includes('/file/') && [401, 403, 429].includes(res.status())) {
        fileErrors.push(`${res.status()} ${res.url().split('?')[0]}`);
      }
    });
    await page.goto(`/batches/${batchId}`);
    await waitReady(page);

    const thumbs = page.locator('img[src*="/api/v1/images/"]');
    await expect(thumbs).toHaveCount(2, { timeout: 10_000 });
    for (const src of await thumbs.evaluateAll((els) => els.map((el) => el.getAttribute('src') ?? ''))) {
      expect(src).toContain('sig=');
      expect(src).not.toContain('token=');
    }
    await expect
      .poll(() => thumbs.evaluateAll((els) => els.filter((el) => (el as HTMLImageElement).naturalWidth > 0).length))
      .toBe(2);
    expect(fileErrors, `image file errors: ${fileErrors.join(', ')}`).toHaveLength(0);

    // Opened from a batch, the image's Go back returns to the batch
    await thumbs.first().dblclick();
    await expect(page).toHaveURL(new RegExp(`/batches/${batchId}/images/[0-9a-f-]{36}$`));
    await page.getByRole('button', { name: 'Go back' }).click();
    await expect(page).toHaveURL(new RegExp(`/batches/${batchId}$`));
    assertNoErrors();
  });

  test('BT9: Removing an image from the batch keeps it in the library', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await page.goto(`/batches/${batchId}`);
    await waitReady(page);
    const cards = page.locator('.MuiCard-root').filter({ has: page.locator('img[src*="/api/v1/images/"]') });
    await expect(cards).toHaveCount(2, { timeout: 10_000 });

    await cards.first().click();
    await page.getByRole('button', { name: 'Remove Selected' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(
      'Remove 1 selected images from this batch? The images will not be deleted from your library.',
    );
    await dialog.getByRole('button', { name: 'Remove' }).click();

    await expect(page.getByText('Removed 1 images from batch')).toBeVisible({ timeout: 10_000 });
    await expect(cards).toHaveCount(1);
    await expect(page.getByText('1 images', { exact: true })).toBeVisible();
    await goToImages(page);
    await expectLibraryCount(page, 3);
    assertNoErrors();
  });

  test('BT10: Deleting the batch leaves the library images', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToBatches(page);
    await openBatchMenu(page, RENAMED);
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();

    await expect(page.getByText('Batch deleted')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('No batches yet')).toBeVisible();
    await goToImages(page);
    await expectLibraryCount(page, 3);
    assertNoErrors();
  });
});
