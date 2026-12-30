// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for the upscale, on the real sidecar and its Real-ESRGAN model (`make setup` fetches it):
 * - US2: choosing an upscale shows the time estimate, labelled as one, before anything starts;
 * - US3: a real upscale job shows its stage, and Cancel (with its confirmation) stops it: the card says Cancelled and
 *   the API holds the job cancelled;
 * - US4: a small upscale runs to Completed on the model, and the image's history has no Lanczos fallback note.
 *
 * Serial: US3 leaves the worker busy for a moment. The shell's own bridge (native dialogs) is the desktop smoke test.
 */
import { test, expect, type Page } from './helpers/fixtures';
import { goToImages, trackConsoleErrors, waitReady } from './helpers/page-helpers';
import { FIXTURES } from './helpers/test-image';
import {
  addImagesToBatchViaApi,
  apiGet,
  cancelJobViaApi,
  createBatchViaApi,
  resetUserData,
  importImageViaApi,
} from './helpers/data';

test.beforeAll(async () => {
  await resetUserData();
});

const JOBS = /\/api\/v1\/jobs\/$/;

async function openBatch(page: Page, batchId: string): Promise<void> {
  await page.goto(`/batches/${batchId}`);
  await waitReady(page);
}

/** Output Format & Size, Upscale: choose the scale. */
async function chooseUpscale(page: Page, scale: '2x' | '3x' | '4x'): Promise<void> {
  const header = page.getByRole('button', { name: /^Output Format & Size/ });
  if ((await header.getAttribute('aria-expanded')) !== 'true') await header.click();
  await page.getByRole('combobox', { name: /^Upscale/ }).click();
  await page.getByRole('option', { name: scale, exact: true }).click();
}

test.describe.serial('Upscale', () => {
  let bigBatch = '';
  let smallBatch = '';
  let smallImage = '';

  test('US2: Choosing an upscale shows the estimate before the start', async ({ page }) => {
    test.setTimeout(120_000);
    const assertNoErrors = trackConsoleErrors(page);
    const big = await importImageViaApi(FIXTURES.square);
    bigBatch = await createBatchViaApi(`E2E-Upscale-Big-${Date.now()}`);
    await addImagesToBatchViaApi(bigBatch, [big]);
    const small = await importImageViaApi(FIXTURES.png);
    smallImage = small;
    smallBatch = await createBatchViaApi(`E2E-Upscale-Small-${Date.now()}`);
    await addImagesToBatchViaApi(smallBatch, [small]);

    await openBatch(page, bigBatch);
    await expect(page.getByText(/Estimate:/)).toHaveCount(0);
    const asked = page.waitForResponse((res) => res.url().includes('/api/v1/jobs/estimate/'));
    await chooseUpscale(page, '2x');
    const response = await asked;
    expect(response.status()).toBe(200);
    expect(response.url()).toContain('width=1000');
    expect(response.url()).toContain('height=1000');
    expect(response.url()).toContain('scale=2');
    await expect(page.getByText(/Estimate:/)).toBeVisible();
    await expect(page.getByText(/about .* for the largest image/)).toBeVisible();
    // Real-ESRGAN is installed, so there is no Lanczos reason to acknowledge
    await expect(page.getByRole('checkbox', { name: /use Lanczos/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Process All (1 image)' })).toBeEnabled();
    assertNoErrors();
  });

  test('US3: A running upscale shows its stage and Cancel stops it', async ({ page }) => {
    test.setTimeout(180_000);
    const assertNoErrors = trackConsoleErrors(page);
    await openBatch(page, bigBatch);
    await chooseUpscale(page, '2x');
    await expect(page.getByText(/Estimate:/)).toBeVisible();
    const submitted = page.waitForResponse(
      (res) => res.request().method() === 'POST' && JOBS.test(res.url()),
    );
    await page.getByRole('button', { name: 'Process All (1 image)' }).click();
    const created = await submitted;
    expect(created.status()).toBe(201);
    const jobId = ((await created.json()) as { id: string }).id;

    try {
      // The job list polls every 3 s; the model loads, then each tile reports
      await expect(page.getByText(/^Upscaling/)).toBeVisible({ timeout: 120_000 });
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Cancel job' }).click();
      await expect(page.locator('.MuiChip-root').filter({ hasText: /^Cancelled$/ })).toBeVisible({
        timeout: 30_000,
      });
      const job = await apiGet(`/api/v1/jobs/${jobId}/`);
      expect((job.body as { status: string }).status).toBe('cancelled');
    } finally {
      await cancelJobViaApi(jobId);
    }
    assertNoErrors();
  });

  test('US4: A small upscale completes on the model, with no Lanczos fallback note', async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const assertNoErrors = trackConsoleErrors(page);
    await openBatch(page, smallBatch);
    await chooseUpscale(page, '2x');
    await expect(page.getByText(/Estimate:/)).toBeVisible();
    const submitted = page.waitForResponse(
      (res) => res.request().method() === 'POST' && JOBS.test(res.url()),
    );
    await page.getByRole('button', { name: 'Process All (1 image)' }).click();
    expect((await submitted).status()).toBe(201);
    await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible({
      timeout: 200_000,
    });

    await page.goto(`/images/${smallImage}`);
    await waitReady(page);
    await page.getByRole('tab', { name: 'History' }).click();
    await expect(page.getByText('upscale', { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/Enlarged with Lanczos/)).toHaveCount(0);
    assertNoErrors();
  });
});
