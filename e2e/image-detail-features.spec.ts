// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for the image detail page (ImageView) of an imported JPEG with EXIF (test-photo.jpg, 800x600, an
 * iPhone 15 Pro EXIF block): opening it by double-click, the viewer, File Information, EXIF Tags, scoring with
 * the per-test breakdown, Go back, and, before any processing, no variants and a 404 variants ZIP. Tags are
 * tag-management.spec.ts; downloads are download-workflows.spec.ts; variants and Compare are
 * image-comparison.spec.ts.
 *
 * Serial: the tests share the image. No route stubs; scoring runs on the real worker.
 */
import { test, expect, type Page } from './helpers/fixtures';
import { goToImages, openFirstImage, trackConsoleErrors, importFiles } from './helpers/page-helpers';
import { FIXTURES } from './helpers/test-image';
import { apiGet, resetUserData } from './helpers/data';

test.beforeAll(async () => {
  await resetUserData();
});

/** A File Information or EXIF row: its label above its value. */
function attributeRow(page: Page, label: string) {
  return page.getByRole('listitem').filter({ has: page.getByText(label, { exact: true }) });
}

test.describe.serial('Image detail features', () => {
  test('ID1: Double-clicking the image opens its detail page on the Original tab', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await importFiles(page, [FIXTURES.jpeg]);
    await openFirstImage(page);

    await expect(page).toHaveURL(/\/images\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('tab', { name: 'Original' })).toHaveAttribute('aria-selected', 'true');
    // ImageViewer draws on a canvas labelled with the file name
    await expect(page.locator('canvas[aria-label="test-photo.jpg"]')).toBeVisible({ timeout: 10_000 });
    assertNoErrors();
  });

  test('ID2: File Information shows the name, dimensions, type, size and import time', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await openFirstImage(page);

    await expect(page.getByText('File Information')).toBeVisible({ timeout: 10_000 });
    await expect(attributeRow(page, 'Filename')).toContainText('test-photo.jpg');
    await expect(attributeRow(page, 'Dimensions')).toContainText('800x600');
    await expect(attributeRow(page, 'Type')).toContainText('image/jpeg');
    await expect(attributeRow(page, 'File Size')).toContainText(/\d+(\.\d+)?\s*KB/);
    await expect(attributeRow(page, 'Added')).toBeVisible();
    assertNoErrors();
  });

  test('ID3: EXIF Tags show the camera from the file', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await openFirstImage(page);

    await expect(page.getByText('EXIF Tags', { exact: true })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('listitem').filter({ hasText: 'iPhone 15 Pro' }).first()).toBeVisible();
    await expect(page.getByRole('listitem').filter({ hasText: 'Apple' }).first()).toBeVisible();
    assertNoErrors();
  });

  test('ID4: Scoring shows a percentage, and the per-test breakdown opens and closes', async ({ page }) => {
    test.setTimeout(60_000);
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await openFirstImage(page);
    await expect(page.getByRole('heading', { name: 'AI Detection Score' })).toBeVisible({ timeout: 10_000 });

    // The image may already have been scored in the background ("Re-score"); either button scores now
    const scored = page.waitForResponse(
      (res) => res.request().method() === 'POST' && /\/api\/v1\/images\/[0-9a-f-]+\/score\/$/.test(res.url()),
    );
    await page.getByRole('button', { name: /^(Score Now|Re-score)$/ }).click();
    expect((await scored).status()).toBe(200);
    const meter = page.getByRole('meter');
    await expect(meter).toHaveAttribute('aria-label', /^AI detection score: \d+(\.\d+)?% - \w/, { timeout: 30_000 });

    const show = page.getByRole('button', { name: /^Show test details \(\d+ tests\)$/ });
    await show.click();
    await expect(page.getByText(/^Per-test breakdown/)).toBeVisible();
    await page.getByRole('button', { name: /^Hide test details/ }).click();
    await expect(page.getByText(/^Per-test breakdown/)).toBeHidden();
    await expect(show).toBeVisible();
    assertNoErrors();
  });

  test('ID5: Go back returns to the library', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await openFirstImage(page);

    await page.getByRole('button', { name: 'Go back' }).click();
    await expect(page).toHaveURL(/\/images$/);
    await expect(page.getByText('1 images in your library', { exact: true })).toBeVisible();
    assertNoErrors();
  });

  test('ID6: A never-processed image has no variants, and its variants ZIP is a 404', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await openFirstImage(page);
    const imageId = page.url().match(/\/images\/([0-9a-f-]{36})$/)?.[1];
    expect(imageId, 'the detail URL names the image').toBeTruthy();

    // Its library thumbnails are outputs too, but not variants: the list is empty
    const outputs = await apiGet(`/api/v1/images/${imageId}/outputs/`);
    expect(outputs.status).toBe(200);
    expect(outputs.body).toEqual([]);
    await page.getByRole('tab', { name: 'Variants' }).click();
    await expect(
      page.getByText('No processed variants yet. Process this image to create output variants.'),
    ).toBeVisible({ timeout: 10_000 });
    expect((await apiGet(`/api/v1/images/${imageId}/download-variants/`)).status).toBe(404);
    assertNoErrors();
  });
});
