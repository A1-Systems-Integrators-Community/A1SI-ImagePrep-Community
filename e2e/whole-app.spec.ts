// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for the app as a whole: everything that is on each of its surfaces. Each list here is the whole list.
 *
 * Independent tests; each starts from the data `beforeAll` seeds.
 */
import { test, expect } from './helpers/fixtures';
import {
  addImagesToBatchViaApi,
  apiGet,
  createBatchViaApi,
  importImageViaApi,
  resetUserData,
} from './helpers/data';
import { closeResult, goToImages, pickImages, trackConsoleErrors, waitReady } from './helpers/page-helpers';
import { dragFiles } from './helpers/shell';
import { FIXTURES } from './helpers/test-image';

let batchId = '';

test.beforeAll(async () => {
  await resetUserData();
  batchId = await createBatchViaApi(`E2E-Whole-${Date.now()}`);
  await addImagesToBatchViaApi(batchId, [await importImageViaApi(FIXTURES.jpeg)]);
});

test.afterAll(async () => {
  await resetUserData();
});

test.describe('The app as a whole', () => {
  test('SA1: the sidebar has its rows, the status bar is text alone, and any other path is the library', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await page.goto('/images');
    await waitReady(page);
    const rows = page.locator('nav .MuiList-root').first().getByRole('button');
    await expect(rows).toHaveText(['Images', 'Batches', 'Recently deleted']);
    const status = page.getByRole('contentinfo');
    await expect(status).toContainText('1 image');
    await expect(status.getByRole('button')).toHaveCount(0);

    await page.goto('/anything-else');
    await expect(page).toHaveURL(/\/images$/);
    assertNoErrors();
  });

  test('SA2: the option form has its nine sections, and a batch can be processed with them', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await page.goto(`/batches/${batchId}`);
    await waitReady(page);
    await expect(page.locator('.MuiAccordionSummary-root')).toHaveText([
      /^Output Format & Size/,
      /^Orientation & Geometry/,
      /^Exposure & Tone/,
      /^Color/,
      /^Sharpening & Noise Reduction/,
      /^Lens Corrections/,
      /^Scan & Document Fixes/,
      /^Watermark & Canvas/,
      /^Advanced Operations/,
    ]);
    await expect(page.getByRole('button', { name: 'Process All (1 image)' })).toBeEnabled();
    assertNoErrors();
  });

  test('SA3: the drop sheet says what the app takes, and the page has no file picker of its own', async ({ page }) => {
    await page.goto('/images');
    await waitReady(page);
    const drag = await dragFiles(page, [FIXTURES.jpeg]);
    await expect(page.getByTestId('drop-sheet')).toContainText(
      'Images and folders of images. JPEG, PNG, WebP, AVIF and TIFF (up to 50 MB).',
    );
    await expect(page.locator('input[type="file"]')).toHaveCount(0);
    await drag.leave();
    await expect(page.getByTestId('drop-sheet')).toHaveCount(0);
  });

  test('SA4: a file of another type is refused by name, and an address the API does not have is a plain 404', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await pickImages(page, [FIXTURES.invalid]);
    await expect(page.getByText('No images were imported.')).toBeVisible({ timeout: 30_000 });
    const refused = page.getByRole('list', { name: 'Items that could not be imported' }).getByRole('listitem');
    await expect(refused).toHaveText([/test-invalid\.txt.*This kind of file isn’t supported\./s]);
    await closeResult(page);

    expect(await apiGet('/api/v1/no-such-address/')).toEqual({ status: 404, body: { detail: 'Not found.' } });
    assertNoErrors();
  });
});
