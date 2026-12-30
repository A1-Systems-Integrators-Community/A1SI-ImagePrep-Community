// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The main pages over the library the flows left behind. Named to run last: it needs their batches and deletes one
// picture.
import { test, expect } from '../../helpers/fixtures';
import { createBatch, goToImages } from '../../helpers/page-helpers';
import { createBatchViaApi } from '../../helpers/data';
import { proofModule } from '../lib/module';
import { choose, filter, goToBatchFromList, look } from './screens';

test('U9 the main pages at a desktop and a small window', async ({ page }) => {
  // A picture deleted from the library leaves its batch: it is not shown, counted or processed.
  await goToImages(page);
  await page.getByPlaceholder('Filename, notes, tags...').fill('statue-02');
  await expect(page.locator('main img[alt]')).toHaveCount(1);
  const doomed = page.locator('.MuiCard-root').filter({ has: page.getByRole('img', { name: 'statue-02.jpg', exact: true }) });
  await doomed.getByRole('checkbox').click();
  await page.getByRole('button', { name: 'Delete 1 selected' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await goToBatchFromList(page, 'UI platform preset');
  await expect(page.getByRole('button', { name: 'Process All (1 image)' })).toBeVisible();
  await look(page, 'u9-batch-after-delete');

  // The picker marks every picture of the large batch, those past the page's first 50 too. The page
  // lists the earliest imports first, so the last one imported is among those it has not loaded.
  await goToBatchFromList(page, 'UI large simple');
  await page.getByRole('button', { name: 'Add Images' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByPlaceholder('Search images by filename...').fill('astro-02.jpg');
  await expect(dialog.getByText('Already in batch')).toBeVisible();
  await look(page, 'u9-picker-already-in-batch');
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  // The Batches filters and search.
  await page.goto('/batches');
  const search = page.getByPlaceholder('Name or description...');
  await search.fill('complex');
  await expect(page.getByRole('main').getByText('UI complex', { exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByText('UI small simple', { exact: true })).toHaveCount(0);
  await look(page, 'u9-batches-search');
  await search.fill('no such batch');
  await expect(page.getByText('No batches match these filters')).toBeVisible();
  await expect(search).toBeVisible();
  await look(page, 'u9-batches-no-match');
  await search.fill('');
  await filter(page, () => choose(page, /^Type/, 'TIFF'));
  await expect(page.getByText('No batches match these filters')).toBeVisible();
  await filter(page, () => choose(page, /^Type/, 'PNG'));
  for (const batch of ['UI large simple', ...(proofModule.ui?.pngBatches ?? [])]) {
    await expect(page.getByRole('main').getByText(batch, { exact: true })).toBeVisible();
  }
  await expect(page.getByRole('main').getByText('UI complex', { exact: true })).toHaveCount(0);
  await look(page, 'u9-batches-type-filter');
  await page.getByRole('button', { name: 'Clear Filters' }).click();
  await filter(page, async () => {
    await page.getByLabel('From', { exact: true }).fill('2000-01-01');
    await page.getByLabel('To', { exact: true }).fill('2000-01-02');
  });
  await expect(page.getByText('No batches match these filters')).toBeVisible();

  // The Images page says the same under a filter that matches nothing.
  await goToImages(page);
  await page.getByPlaceholder('Filename, notes, tags...').fill('no such picture');
  await expect(page.getByText('No images match these filters')).toBeVisible();
  await look(page, 'u9-images-no-match');

  // Enough batches that the flows' own are past the first page of 50; the newest has a long name.
  for (let i = 1; i <= 50; i++) await createBatchViaApi(`Filler ${i}`);
  await createBatch(page, 'A batch with a long descriptive name, as a client job might be called, 2026-12-21');
  // And one with nowhere to break a line, as file-like names have.
  await createBatchViaApi('client_campaign_spring_collection_final_approved_version_2_2026_12_21_export');
  for (const [width, height] of [[1440, 960], [1024, 700]] as const) {
    await page.setViewportSize({ width, height });
    for (const route of ['images', ...(proofModule.ui?.pages ?? []), 'batches']) {
      await page.goto(`/${route}`);
      await expect(page.locator('main')).toBeVisible();
      await look(page, `u9-${route}-${width}`);
    }
    // Settings, over the page
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await look(page, `u9-settings-${width}`);
    await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close' }).click();
    // The app opens on the library
    await page.goto('/');
    await expect(page).toHaveURL(/\/images$/);
    await page.goto('/batches');
    const oldest = page.getByRole('main').getByText('UI small simple', { exact: true });
    await expect(page.getByRole('main').getByText(/^A batch with a long/)).toBeVisible();
    await expect(oldest).toHaveCount(0);
    await page.getByRole('button', { name: 'Load More' }).click();
    await expect(oldest).toBeVisible();
    await look(page, `u9-batches-all-${width}`);
    // In the list view each row keeps its buttons inside the window, however long the name.
    await page.getByRole('button', { name: /list view/i }).click();
    await look(page, `u9-batches-list-${width}`);
    const actions = await page.getByRole('button', { name: 'Batch actions' }).evaluateAll((buttons) =>
      Math.max(...buttons.map((b) => b.getBoundingClientRect().right)),
    );
    expect.soft(actions, 'the row actions are inside the window').toBeLessThanOrEqual(width);
    await page.getByRole('button', { name: /grid view/i }).click();
    await page.goto('/batches');
    await page.getByRole('button', { name: 'Load More' }).click();
    await oldest.click();
    await page.waitForURL(/\/batches\/[0-9a-f-]+/);
    await expect(page.getByRole('button', { name: 'Add Images' })).toBeVisible();
    await look(page, `u9-batch-${width}`);
  }
});
