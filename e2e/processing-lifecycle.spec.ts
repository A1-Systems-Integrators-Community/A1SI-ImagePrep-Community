// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for processing a batch of two images (a JPEG and a PNG):
 * - the options editor's sections, including the Advanced Operations toggles the API accepts;
 * - presets: save the current options, Reset, load the preset back, delete it;
 * - a real job on the worker: Process All runs to Completed, the run history shows the options it ran with, and the
 *   image gains a variant;
 * - cancelling a job, against stubbed job routes (a real job finishes before a click could cancel it; the real
 *   upscale cancel is upscale.spec.ts), with its confirmation and the stage and ETA the card shows;
 * - the editor's Zod schema, on the Crop Ratio field: a valid ratio goes out with Process All and the job runs it to
 *   Completed; an invalid one shows the schema's message under the field and Process All posts nothing;
 * - renaming a run from its card's menu: the field keeps the focus for typing, and exactly one PATCH goes out, with
 *   the new name, which the card then shows.
 *
 * Serial: the tests share the batch. Platform presets are platform-presets.spec.ts.
 */
import { test, expect, type Locator, type Page, type Request } from './helpers/fixtures';
import {
  addImagesToBatch,
  createBatch,
  goToImages,
  trackConsoleErrors,
  importFiles,
  waitReady,
} from './helpers/page-helpers';
import { FIXTURES } from './helpers/test-image';
import { apiGet, cancelJobViaApi, resetUserData } from './helpers/data';

test.beforeAll(async () => {
  await resetUserData();
});

const SECTIONS = [
  'Output Format & Size',
  'Orientation & Geometry',
  'Exposure & Tone',
  'Color',
  'Sharpening & Noise Reduction',
  'Lens Corrections',
  'Scan & Document Fixes',
  'Watermark & Canvas',
  'Advanced Operations',
];
const ADVANCED_TOGGLES = ['Film Grain', 'Red-Eye Removal', 'Deconvolution Sharpen', 'Content Dewarp', 'Optimize File Size'];

/** An option section's accordion header. */
function section(page: Page, name: string) {
  return page.getByRole('button', { name: new RegExp(`^${name.replace(/[&]/g, '\\$&')}`) });
}

/** Open an option section (a click on an open one would close it). */
async function expandSection(page: Page, name: string): Promise<void> {
  const header = section(page, name);
  if ((await header.getAttribute('aria-expanded')) !== 'true') await header.click();
  await expect(header).toHaveAttribute('aria-expanded', 'true');
}

/** POST /jobs/: Process All. */
const JOBS = /\/api\/v1\/jobs\/$/;
/** One job's URL, which a rename PATCHes. */
const JOB = /\/api\/v1\/jobs\/[0-9a-f-]{36}\/$/;
/** The Crop Ratio field's hint while its value is valid, and the editor schema's message when it isn't. */
const CROP_RATIO_HINT = 'Largest centred crop with this ratio';
const CROP_RATIO_ERROR = 'Use W:H, e.g. 16:9';

/** Choose the Aspect Ratio crop and type `ratio` into Crop Ratio, which appears with it; returns that field. */
async function enterCropRatio(page: Page, ratio: string): Promise<Locator> {
  await expandSection(page, 'Output Format & Size');
  await page.getByRole('combobox', { name: /^Crop Mode/ }).click();
  await page.getByRole('option', { name: 'Aspect Ratio', exact: true }).click();
  const field = page.getByRole('textbox', { name: /^Crop Ratio/ });
  await field.fill(ratio);
  await expect(field).toHaveValue(ratio);
  return field;
}

test.describe.serial('Processing lifecycle', () => {
  const STAMP = Date.now();
  const BATCH_NAME = `E2E-Processing-${STAMP}`;
  const PRESET_NAME = `E2E-Preset-${STAMP}`;
  let batchId = '';

  async function openBatch(page: Page): Promise<void> {
    await page.goto(`/batches/${batchId}`);
    await waitReady(page);
    await expect(page.getByRole('heading', { name: BATCH_NAME, level: 1 })).toBeVisible();
  }

  test('PL1: A batch with a JPEG and a PNG', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await importFiles(page, [FIXTURES.jpeg, FIXTURES.png]);
    batchId = await createBatch(page, BATCH_NAME);
    expect(batchId).toMatch(/^[0-9a-f-]{36}$/);
    await addImagesToBatch(page, 2);
    await expect(page.getByRole('button', { name: 'Process All (2 images)' })).toBeEnabled();
    assertNoErrors();
  });

  test('PL2: The options editor offers every section and the advanced toggles', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await checkEveryOption(page);
    assertNoErrors();
  });

  async function checkEveryOption(page: Page): Promise<void> {
    await openBatch(page);

    for (const name of SECTIONS) {
      await expect(section(page, name)).toBeVisible();
    }
    await expandSection(page, 'Advanced Operations');
    for (const label of ADVANCED_TOGGLES) {
      await expect(page.getByText(label, { exact: true })).toBeVisible();
    }
  }

  test('PL3: Save as Preset, Reset, then loading the preset restores the options', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await openBatch(page);
    await expandSection(page, 'Output Format & Size');
    const format = page.getByRole('combobox', { name: /^Output Format/ });
    const width = page.getByLabel('Width', { exact: true });

    await format.click();
    await page.getByRole('option', { name: 'WebP', exact: true }).click();
    await width.fill('640');

    await page.getByRole('button', { name: 'Save as Preset' }).click();
    const manager = page.getByRole('dialog');
    await expect(manager.getByRole('heading', { name: 'Manage Presets' })).toBeVisible();
    await manager.getByPlaceholder('Preset name').fill(PRESET_NAME);
    await manager.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText(`Preset "${PRESET_NAME}" saved`)).toBeVisible({ timeout: 10_000 });
    await manager.getByRole('button', { name: 'Close' }).click();
    await expect(manager).toBeHidden();

    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect(width).toHaveValue('');
    await expect(format).toHaveText('PNG');

    await page.getByRole('combobox', { name: /Load Preset/ }).click();
    await page.getByRole('option', { name: PRESET_NAME, exact: true }).click();
    await expect(width).toHaveValue('640');
    await expect(format).toHaveText('WebP');
    assertNoErrors();
  });

  test('PL4: Process All runs a real job to Completed', async ({ page }) => {
    test.setTimeout(180_000);
    const assertNoErrors = trackConsoleErrors(page);
    await submitJob(page);
    await expect(page.getByText('Processing all images in batch')).toBeVisible();

    // The job list polls every 3 s
    await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible({ timeout: 150_000 });
    assertNoErrors();
  });

  async function submitJob(page: Page): Promise<void> {
    await openBatch(page);

    // WebP at 640 px wide (the JPEG's variant is 640x480, a size no library thumbnail has: 96, 200, 400)
    await expandSection(page, 'Output Format & Size');
    await page.getByRole('combobox', { name: /^Output Format/ }).click();
    await page.getByRole('option', { name: 'WebP', exact: true }).click();
    await page.getByLabel('Width', { exact: true }).fill('640');

    const submitted = page.waitForResponse(
      (res) => res.request().method() === 'POST' && /\/api\/v1\/jobs\/$/.test(res.url()),
    );
    await page.getByRole('button', { name: 'Process All (2 images)' }).click();
    expect((await submitted).status(), 'the job is accepted').toBe(201);
  }

  test('PL5: The run history shows the options the job ran with', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await openBatch(page);

    await expect(page.getByText('Processing Jobs')).toBeVisible();
    await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Toggle details' }).first().click();
    await expect(page.getByText('Processing options:').first()).toBeVisible();
    await expect(page.getByText(/^Format: WEBP/).first()).toBeVisible();
    assertNoErrors();
  });

  test('PL6: The processed JPEG has exactly one variant, the job output: 640x480 WebP', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await openBatch(page);

    await page.getByRole('img', { name: 'test-photo.jpg' }).dblclick();
    await expect(page).toHaveURL(new RegExp(`/batches/${batchId}/images/[0-9a-f-]{36}$`));
    await page.getByRole('tab', { name: 'Variants' }).click();
    // One job, one variant: the library thumbnails are not variants
    const variants = page.locator('.MuiCard-root').filter({ hasText: /\d+x\d+ - [A-Z]+/ });
    await expect(variants).toHaveCount(1, { timeout: 15_000 });
    await expect(variants).toContainText('640x480 - WEBP');
    assertNoErrors();
  });

  test('PL7: Deleting the preset from Manage Presets', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await openBatch(page);

    await page.getByRole('button', { name: 'Save as Preset' }).click();
    const manager = page.getByRole('dialog', { name: 'Manage Presets' });
    await manager.getByRole('button', { name: `Delete preset ${PRESET_NAME}` }).click();
    const confirm = page.getByRole('dialog', { name: 'Delete Preset' });
    await confirm.getByRole('button', { name: 'Delete' }).click();

    await expect(page.getByText('Preset deleted')).toBeVisible({ timeout: 10_000 });
    await expect(manager.getByRole('button', { name: `Delete preset ${PRESET_NAME}` })).toHaveCount(0);
    assertNoErrors();
  });

  test('PL8: Cancelling a running job (stubbed job routes) shows Cancelled', async ({ page }) => {
    test.setTimeout(60_000);
    const assertNoErrors = trackConsoleErrors(page);
    const fakeJobId = '00000000-0000-4000-8000-000000000001';
    let fakeStatus: 'pending' | 'running' | 'cancelled' = 'pending';
    let posted = false;
    let cancelCalled = false;
    const buildJob = () => ({
      id: fakeJobId,
      name: `PL8-Cancel-${STAMP}`,
      status: fakeStatus,
      total_images: 2,
      completed_images: 0,
      failed_images: 0,
      preset_name: null,
      options_snapshot: {},
      progress_percent: fakeStatus === 'running' ? 40 : 0,
      stage: fakeStatus === 'running' ? 'upscale' : '',
      image_progress: fakeStatus === 'running' ? 0.5 : 0,
      image_eta_seconds: fakeStatus === 'running' ? 120 : null,
      created_at: '2026-11-02T00:00:00Z',
      updated_at: '2026-11-02T00:00:00Z',
      batch: batchId,
    });
    // The job list (with or without a query string) and the stubbed job itself
    await page.route(/\/api\/v1\/jobs\/(\?.*)?$/, async (route) => {
      const method = route.request().method();
      if (method === 'POST') {
        posted = true;
        fakeStatus = 'pending';
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(buildJob()) });
      }
      if (method === 'GET') {
        // No job until Process All posts one (an active job hides the button)
        if (posted && fakeStatus === 'pending') fakeStatus = 'running';
        const results = posted ? [buildJob()] : [];
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ count: results.length, next: null, previous: null, results }),
        });
      }
      return route.fallback();
    });
    await page.route(`**/api/v1/jobs/${fakeJobId}/`, (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      // The poll of the one job moves it on, as the list's does
      if (fakeStatus === 'pending') fakeStatus = 'running';
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(buildJob()) });
    });
    await page.route(`**/api/v1/jobs/${fakeJobId}/cancel/`, async (route) => {
      cancelCalled = true;
      fakeStatus = 'cancelled';
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(buildJob()) });
    });
    // Hide the real run history, so the only job on the page is the stubbed one
    await page.route(/\/api\/v1\/batches\/[0-9a-f-]+\/runs\//, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
    );
    await openBatch(page);

    await page.getByRole('button', { name: 'Process All (2 images)' }).click();
    const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
    await expect(cancel).toBeVisible({ timeout: 15_000 });
    // The running job shows its stage and the time left for the image
    await expect(page.getByText('Upscaling, about 2 min left for this image')).toBeVisible({ timeout: 15_000 });
    // Cancel asks first; keeping the job sends nothing
    await cancel.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Keep running' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
    expect(cancelCalled).toBe(false);
    await cancel.click();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel job' }).click();
    await expect.poll(() => cancelCalled).toBe(true);
    await expect(page.locator('.MuiChip-root').filter({ hasText: /^Cancelled$/ })).toBeVisible({ timeout: 15_000 });
    assertNoErrors();
  });

  test('PL9: A valid Crop Ratio goes out with Process All, and the job runs it to Completed', async ({ page }) => {
    test.setTimeout(180_000);
    const assertNoErrors = trackConsoleErrors(page);
    await openBatch(page);

    const ratio = await enterCropRatio(page, '1:1');
    await expect(ratio).toHaveAccessibleDescription(CROP_RATIO_HINT);

    const posted = page.waitForRequest((req) => req.method() === 'POST' && JOBS.test(req.url()));
    await page.getByRole('button', { name: 'Process All (2 images)' }).click();
    const request = await posted;
    expect(request.postDataJSON()).toMatchObject({
      batch_id: batchId,
      crop_mode: 'aspect_ratio',
      crop_aspect_ratio: '1:1',
    });
    const response = await request.response();
    expect(response?.status(), 'the job is accepted').toBe(201);
    const job = (await response?.json()) as { id: string; options_snapshot: Record<string, unknown> };

    // This job (PL4's is Completed too) is followed by id to its end on the worker; if anything below fails first,
    // the finally cancels it, so no work outlives the spec
    const TERMINAL = /^(completed|partial|failed|cancelled)$/;
    let final: { status?: string; completed_images?: number; failed_images?: number } = {};
    try {
      expect(job.options_snapshot).toMatchObject({ crop_mode: 'aspect_ratio', crop_aspect_ratio: '1:1' });
      await expect(page.getByText('Processing all images in batch')).toBeVisible();
      await expect
        .poll(
          async () => {
            final = ((await apiGet(`/api/v1/jobs/${job.id}/`)).body ?? {}) as typeof final;
            return final.status;
          },
          { timeout: 150_000, intervals: [2_000] },
        )
        .toMatch(TERMINAL);
    } finally {
      if (!TERMINAL.test(final.status ?? '')) await cancelJobViaApi(job.id);
    }
    expect(final).toMatchObject({ status: 'completed', completed_images: 2, failed_images: 0 });
    assertNoErrors();
  });

  test('PL10: An invalid Crop Ratio shows the schema\'s message, and Process All posts nothing', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    const posts: string[] = [];
    page.on('request', (req) => {
      if (req.method() === 'POST' && JOBS.test(req.url())) posts.push(req.url());
    });
    await openBatch(page);

    // The editor checks as you type, so the message is there before any click: it is not the refusal's signal
    const ratio = await enterCropRatio(page, '16x9');
    await expect(ratio).toHaveAccessibleDescription(CROP_RATIO_ERROR);

    // The click takes the focus to the button; only the editor's refusal (validate() and setFocus) brings it back,
    // and Process All's handler decides whether to send right after that, in the same task
    await page.getByRole('button', { name: 'Process All (2 images)' }).click();
    await expect(ratio).toBeFocused();
    await expect(ratio).toHaveAttribute('aria-invalid', 'true');
    expect(posts, 'no job was posted').toEqual([]);
    assertNoErrors();
  });

  test('PL11: Renaming a run from its card sends one PATCH with the new name, and the card shows it', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    const newName = `Renamed run ${STAMP}`;
    await openBatch(page);
    await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible({ timeout: 10_000 });

    // Every job PATCH from before the menu opens: the field used to submit the unchanged name as it opened
    const patches: Request[] = [];
    page.on('request', (req) => {
      if (req.method() === 'PATCH' && JOB.test(req.url())) patches.push(req);
    });

    await page.getByRole('button', { name: 'Job actions' }).first().click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    // The field opens with the focus, ready for typing
    const field = page.getByRole('textbox', { name: 'Run name' });
    await expect(field).toBeFocused();
    await field.fill(newName);

    const renamed = page.waitForRequest((req) => req.method() === 'PATCH' && JOB.test(req.url()));
    await field.press('Enter');
    expect((await renamed).postDataJSON()).toEqual({ name: newName });

    await expect(page.getByText(newName, { exact: true })).toBeVisible();
    await expect(field).toBeHidden();
    // Exactly one, with the new name: nothing went out before it was confirmed, or after
    expect(patches.map((req) => req.postDataJSON())).toEqual([{ name: newName }]);
    assertNoErrors();
  });
});
