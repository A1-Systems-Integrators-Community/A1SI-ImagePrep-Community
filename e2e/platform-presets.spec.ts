// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for the platform presets in a batch's "Load Preset" select.
 *
 * Covers selecting LinkedIn Profile, Twitter/X Header and YouTube Thumbnail and the resize Width and
 * Height they fill in, then "Custom (start fresh)" clearing them; and a width-only responsive breakpoint,
 * "Responsive 640w": its label, the options it loads (Width 640 and no Height, Fit, never enlarge, WebP), a
 * job sent by its preset_id that shrinks the 800x600 JPEG to 640x480 and leaves the 100 px PNG as it is, and an
 * edit after it sending the options inline, fit_down included; and an edit after "Instagram Profile" keeping its
 * circle crop, which no control shows.
 *
 * Serial: the tests share one batch of two images. No route stubs. A job test that fails cancels its job, so the
 * next test never meets one running.
 */
import { test, expect, type Page } from './helpers/fixtures';
import {
  addImagesToBatch,
  createBatch,
  goToImages,
  trackConsoleErrors,
  importFiles,
  waitForJobCompleted,
  waitReady,
} from './helpers/page-helpers';
import { FIXTURES } from './helpers/test-image';
import { apiGet, cancelJobViaApi, listImagesViaApi, resetUserData } from './helpers/data';

test.beforeAll(async () => {
  await resetUserData();
});
// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const timestamp = Date.now();
const BATCH_NAME = `E2E-PlatformPresets-${timestamp}`;

/** The breakpoint the job tests use: 640 is narrower than the 800 px JPEG and wider than the 100 px PNG. */
const BREAKPOINT = 'Responsive 640w';

/** Open the batch's "Load Preset" select; platform presets are its options, grouped by platform. */
async function openPresetSelect(page: Page): Promise<void> {
  const select = page.getByRole('combobox', { name: /Load Preset/ });
  await expect(select).toBeVisible({ timeout: 10_000 });
  await select.click();
  await expect(page.getByRole('listbox')).toBeVisible({ timeout: 3_000 });
}

async function choosePreset(page: Page, option: RegExp): Promise<void> {
  await openPresetSelect(page);
  await page.getByRole('option', { name: option }).click();
  await expect(page.getByRole('listbox')).toBeHidden({ timeout: 3_000 });
}

/** The resize Width and Height fields of the processing options. */
function resizeFields(page: Page) {
  return {
    width: page.getByLabel('Width', { exact: true }),
    height: page.getByLabel('Height', { exact: true }),
  };
}

/** Choose the breakpoint and wait until the form shows what its preset loaded. */
async function chooseBreakpoint(page: Page): Promise<void> {
  await choosePreset(page, /^Responsive 640w \(640w\)$/);
  const { width, height } = resizeFields(page);
  await expect(width).toHaveValue('640');
  await expect(height).toHaveValue('');
}

/** The id of the system preset seeded from the breakpoint's entry, as `GET /platform-presets/` lists it. */
async function breakpointPresetId(): Promise<string> {
  const { status, body } = await apiGet('/api/v1/platform-presets/');
  expect(status).toBe(200);
  const entry = (body as { name: string; preset_id: string | null }[]).find((e) => e.name === BREAKPOINT);
  expect(entry?.preset_id, `${BREAKPOINT} is seeded`).toMatch(/^[0-9a-f-]{36}$/);
  return entry!.preset_id!;
}

/** Click Process All and return the job request's body and the accepted job. */
async function processAll(page: Page): Promise<{ sent: Record<string, unknown>; job: Record<string, unknown> }> {
  const submitted = page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/api\/v1\/jobs\/$/.test(res.url()),
  );
  await page.getByRole('button', { name: 'Process All (2 images)' }).click();
  const response = await submitted;
  expect(response.status(), 'the job is accepted').toBe(201);
  return {
    sent: response.request().postDataJSON() as Record<string, unknown>,
    job: (await response.json()) as Record<string, unknown>,
  };
}

/**
 * Run a job test's checks, which end with the wait for completion; if any fails (a timeout included), cancel the
 * job, so the next test doesn't meet it running (Process All stays off while a job is active).
 */
async function cancelUnlessCompleted(jobId: string, checks: () => Promise<void>): Promise<void> {
  let completed = false;
  try {
    await checks();
    completed = true;
  } finally {
    if (!completed) await cancelJobViaApi(jobId);
  }
}

/** The output `jobId` made from the library image named `filename`, as `GET /images/{id}/outputs/` lists it. */
async function outputOf(filename: string, jobId: string): Promise<Record<string, unknown> | undefined> {
  const image = (await listImagesViaApi()).find((i) => i.filename === filename);
  expect(image, `${filename} is in the library`).toBeDefined();
  const { status, body } = await apiGet(`/api/v1/images/${image!.id}/outputs/`);
  expect(status).toBe(200);
  return (body as Record<string, unknown>[]).find((output) => output.job === jobId);
}

// ===========================================================================
// SERIAL TEST SUITE
// ===========================================================================

test.describe.serial('Platform presets', () => {
  let batchId: string;

  test('PP1: A batch with two images', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await importFiles(page, [FIXTURES.jpeg, FIXTURES.png]);

    batchId = await createBatch(page, BATCH_NAME);
    expect(batchId).toMatch(/^[0-9a-f-]{36}$/);
    await addImagesToBatch(page, 2);
    await expect(page.getByRole('heading', { name: BATCH_NAME, level: 1 })).toBeVisible();
    assertNoErrors();
  });

  test('PP2: The Load Preset select lists the platform presets with their sizes', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);

    await page.goto(`/batches/${batchId}`);
    await waitReady(page);

    await openPresetSelect(page);

    // The platform presets the next tests use are offered, with their sizes; a breakpoint with its width alone
    for (const name of [
      /^LinkedIn Profile \(400x400\)$/,
      /^Twitter\/X Header \(1500x500\)$/,
      /^YouTube Thumbnail \(1280x720\)$/,
      /^Responsive 640w \(640w\)$/,
      /^Responsive 1920w \(1920w\)$/,
    ]) {
      await expect(page.getByRole('option', { name })).toBeVisible();
    }

    await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox')).toBeHidden({ timeout: 3_000 });

    assertNoErrors();
  });

  test('PP3: Select "LinkedIn Profile" — verify 400x400 auto-fill', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);

    await page.goto(`/batches/${batchId}`);
    await waitReady(page);

    await choosePreset(page, /^LinkedIn Profile \(400x400\)$/);

    const { width, height } = resizeFields(page);
    await expect(width).toHaveValue('400');
    await expect(height).toHaveValue('400');

    assertNoErrors();
  });

  test('PP4: Select "Twitter/X Header" — verify 1500x500 auto-fill', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);

    await page.goto(`/batches/${batchId}`);
    await waitReady(page);

    // PLATFORM_PRESETS in engine/packages/jobs-api/src/platform-presets.ts names the 1500x500 preset "Twitter/X Header".
    await choosePreset(page, /^Twitter\/X Header \(1500x500\)$/);

    const { width, height } = resizeFields(page);
    await expect(width).toHaveValue('1500');
    await expect(height).toHaveValue('500');

    assertNoErrors();
  });

  test('PP5: Select "YouTube Thumbnail" — verify dimensions auto-fill', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);

    await page.goto(`/batches/${batchId}`);
    await waitReady(page);

    await choosePreset(page, /^YouTube Thumbnail \(1280x720\)$/);

    const { width, height } = resizeFields(page);
    await expect(width).toHaveValue('1280');
    await expect(height).toHaveValue('720');

    assertNoErrors();
  });

  test('PP6: "Custom (start fresh)" after a platform preset — dimensions clear', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);

    await page.goto(`/batches/${batchId}`);
    await waitReady(page);

    const { width, height } = resizeFields(page);
    await choosePreset(page, /^LinkedIn Profile \(400x400\)$/);
    await expect(width).toHaveValue('400');

    // The select has no clear button; "Custom (start fresh)" resets every option to its default (no size)
    await choosePreset(page, /Custom \(start fresh\)/);
    await expect(width).toHaveValue('');
    await expect(height).toHaveValue('');

    assertNoErrors();
  });

  test('PP7: Select "Responsive 640w" — a width alone, Fit never enlarge, WebP', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);

    await page.goto(`/batches/${batchId}`);
    await waitReady(page);

    // Its seeded preset's values, not a PNG built from the size (the menu's old synthetic preset)
    await chooseBreakpoint(page);
    await expect(page.getByRole('combobox', { name: /^Resize Mode/ })).toHaveText(/^Fit, never enlarge/);
    await expect(page.getByRole('combobox', { name: /^Output Format/ })).toHaveText('WebP');
    await expect(page.getByText('Quality: 85')).toBeVisible();

    assertNoErrors();
  });

  test('PP8: A job by "Responsive 640w" shrinks the JPEG to 640 px and never enlarges the PNG', async ({ page }) => {
    test.setTimeout(180_000);
    const assertNoErrors = trackConsoleErrors(page);
    const presetId = await breakpointPresetId();

    await page.goto(`/batches/${batchId}`);
    await waitReady(page);
    await chooseBreakpoint(page);

    // Sent by the preset's id, so the API freezes the preset's own values
    const { sent, job } = await processAll(page);
    const jobId = job.id as string;
    await cancelUnlessCompleted(jobId, async () => {
      expect(sent).toEqual({ preset_id: presetId, batch_id: batchId });
      expect(job.preset_name).toBe(BREAKPOINT);
      expect(job.options_snapshot).toMatchObject({
        preset_id: presetId,
        target_width: 640,
        target_height: null,
        resize_mode: 'fit_down',
        output_format: 'webp',
        quality: 85,
      });
      await waitForJobCompleted(page, jobId);
    });

    // One variant per image: the 800x600 JPEG shrunk to 640 wide, the 100x100 PNG kept as it is
    const images = await listImagesViaApi();
    for (const [filename, size] of [
      ['test-photo.jpg', { width: 640, height: 480 }],
      ['test-image.png', { width: 100, height: 100 }],
    ] as const) {
      const image = images.find((i) => i.filename === filename);
      expect(image, `${filename} is in the library`).toBeDefined();
      const { status, body } = await apiGet(`/api/v1/images/${image!.id}/outputs/`);
      expect(status).toBe(200);
      expect(body).toEqual([expect.objectContaining({ ...size, format: 'webp', preset_label: BREAKPOINT })]);
    }

    assertNoErrors();
  });

  test('PP9: An edit after "Responsive 640w" sends the options inline, Fit never enlarge included', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const assertNoErrors = trackConsoleErrors(page);

    await page.goto(`/batches/${batchId}`);
    await waitReady(page);
    await chooseBreakpoint(page);
    await resizeFields(page).width.fill('500');

    // The edit wins: the options go inline, and the API takes fit_down from the form too
    const { sent, job } = await processAll(page);
    const jobId = job.id as string;
    await cancelUnlessCompleted(jobId, async () => {
      expect(sent).not.toHaveProperty('preset_id');
      expect(sent).toMatchObject({
        batch_id: batchId,
        target_width: 500,
        target_height: null,
        resize_mode: 'fit_down',
        output_format: 'webp',
        quality: 85,
      });
      expect(job.options_snapshot).toMatchObject({ preset_name: 'Custom (inline)', resize_mode: 'fit_down' });
      await waitForJobCompleted(page, jobId);
    });

    assertNoErrors();
  });

  test('PP10: An edit after "Instagram Profile" keeps its circle crop, which no control shows', async ({ page }) => {
    test.setTimeout(180_000);
    const assertNoErrors = trackConsoleErrors(page);

    await page.goto(`/batches/${batchId}`);
    await waitReady(page);
    await choosePreset(page, /^Instagram Profile \(320x320\)$/);
    const { width } = resizeFields(page);
    await expect(width).toHaveValue('320');
    // The form says the circle crop is on, since nothing else shows it
    await expect(page.getByText(/^Circle crop \(from the preset\)/)).toBeVisible();
    await width.fill('300');

    // Inline after the edit, and the circle crop goes with it (it used to be dropped: a square output)
    const { sent, job } = await processAll(page);
    const jobId = job.id as string;
    await cancelUnlessCompleted(jobId, async () => {
      expect(sent).not.toHaveProperty('preset_id');
      expect(sent).toMatchObject({ target_width: 300, target_height: 320, resize_mode: 'fill', circle_crop: true });
      expect(job.options_snapshot).toMatchObject({ preset_name: 'Custom (inline)', circle_crop: true });
      await waitForJobCompleted(page, jobId);
    });

    // Filled to 300x320, then cut to the centered circle of the 300 px square: a crop that ran
    expect(await outputOf('test-photo.jpg', jobId)).toMatchObject({ width: 300, height: 300, format: 'png' });
    // The run card lists it, as the form does
    await page.getByRole('button', { name: 'Toggle details' }).first().click();
    await expect(page.getByText('Circle crop', { exact: true })).toBeVisible();

    assertNoErrors();
  });
});
