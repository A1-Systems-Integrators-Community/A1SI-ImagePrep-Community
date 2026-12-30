// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for the Variants and Compare tabs of an image processed by a real job (test-photo.jpg, 800x600, to
 * a 640x480 WebP): the variant card (contained, not cropped), Compare from the card, the Original/Processed
 * overlay and its draggable divider, collapsing the variant pane, the differences panel on a wide screen, a second
 * run (320 wide) whose variant, chosen in the variant pane, replaces the overlay's processed image and the differences,
 * and Compare on the older variant's card clicked before the page's own variants load.
 *
 * Serial: the tests share the processed image. No response is stubbed: IC8 holds the outputs requests made after the
 * first, and answers them with the API's own responses (fetchRoute), to fix their order.
 */
import { test, expect, type Page, type Route } from './helpers/fixtures';
import { fetchRoute } from './helpers/launch';
import {
  addImagesToBatch,
  createBatch,
  goToImages,
  processBatchAsWebP,
  trackConsoleErrors,
  importFiles,
  waitReady,
} from './helpers/page-helpers';
import { FIXTURES } from './helpers/test-image';
import { resetUserData } from './helpers/data';

test.beforeAll(async () => {
  await resetUserData();
});

/** The job's output, by its size and format: no library thumbnail (96, 200, 400 px wide) matches it. */
function processedVariant(page: Page) {
  return page.locator('.MuiCard-root').filter({ hasText: '640x480 - WEBP' });
}

test.describe.serial('Image comparison', () => {
  const BATCH_NAME = `E2E-Compare-${Date.now()}`;
  let imageUrl = '';

  async function openCompare(page: Page): Promise<void> {
    await page.goto(imageUrl);
    await waitReady(page);
    await page.getByRole('tab', { name: 'Variants' }).click();
    await processedVariant(page).getByRole('button', { name: /^Compare .* with original$/ }).click();
    await expect(page.getByRole('tab', { name: 'Compare' })).toHaveAttribute('aria-selected', 'true');
  }

  test('IC1: A JPEG processed to a 640-wide WebP', async ({ page }) => {
    test.setTimeout(180_000);
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await importFiles(page, [FIXTURES.jpeg]);
    const batchId = await createBatch(page, BATCH_NAME);
    await addImagesToBatch(page, 1);

    await processBatchAsWebP(page, 640, 1);

    await page.getByRole('img', { name: 'test-photo.jpg' }).dblclick();
    await expect(page).toHaveURL(new RegExp(`/batches/${batchId}/images/[0-9a-f-]{36}$`));
    imageUrl = page.url();
    assertNoErrors();
  });

  test('IC2: The variant card shows the whole output (contain, not cover)', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await page.goto(imageUrl);
    await waitReady(page);
    await page.getByRole('tab', { name: 'Variants' }).click();

    const card = processedVariant(page);
    await expect(card).toHaveCount(1, { timeout: 15_000 });
    await expect(card.locator('.MuiCardMedia-root')).toHaveCSS('object-fit', 'contain');
    assertNoErrors();
  });

  test('IC3: Compare from the card opens the Compare tab with Original and Processed', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await openCompare(page);

    await expect(page.getByRole('img', { name: 'Original' })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('img', { name: 'Processed' })).toBeVisible();
    await expect(page.getByText('Original', { exact: true }).first()).toBeVisible();
    await expect(page.getByText('Processed', { exact: true }).first()).toBeVisible();
    assertNoErrors();
  });

  test('IC4: Dragging the divider moves the split', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await openCompare(page);
    // CompareViewer clips the Original image to the left of the divider, which starts in the middle
    const original = page.getByRole('img', { name: 'Original' });
    const rightInset = async () =>
      Number((await original.evaluate((el) => getComputedStyle(el).clipPath)).match(/inset\(0px ([\d.]+)%/)?.[1]);
    await expect.poll(rightInset).toBe(50);

    const viewer = original.locator('xpath=..');
    const box = await viewer.boundingBox();
    expect(box, 'the compare viewer is laid out').toBeTruthy();
    const midY = box!.y + box!.height / 2;
    await page.mouse.move(box!.x + box!.width / 2, midY);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width * 0.75, midY, { steps: 10 });
    await page.mouse.up();

    // The divider follows the pointer to three quarters: a 25% right inset
    await expect.poll(rightInset).toBeCloseTo(25, 0);
    assertNoErrors();
  });

  test('IC5: The variant pane collapses and expands', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await openCompare(page);

    await expect(page.getByText(/^Variants \(\d+\)$/)).toBeVisible();
    await page.getByRole('button', { name: 'Collapse variants' }).click();
    await expect(page.getByText(/^Variants \(\d+\)$/)).toBeHidden();
    await page.getByRole('button', { name: 'Expand variants' }).click();
    await expect(page.getByText(/^Variants \(\d+\)$/)).toBeVisible();
    assertNoErrors();
  });

  test('IC6: On a wide screen the differences panel describes the variant', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 1600, height: 900 });
    await openCompare(page);

    const row = (label: string) =>
      page.getByRole('listitem').filter({ has: page.getByText(label, { exact: true }) }).first();
    await expect(row('Dimensions')).toContainText('640x480', { timeout: 10_000 });
    await expect(row('Format')).toContainText('WEBP');
    await expect(row('File Size')).toBeVisible();
    assertNoErrors();
  });

  test('IC7: A second run adds a 320x240 variant; choosing it switches the overlay and the differences', async ({ page }) => {
    test.setTimeout(180_000);
    const assertNoErrors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto(imageUrl.replace(/\/images\/[0-9a-f-]{36}$/, ''));
    await waitReady(page);
    await processBatchAsWebP(page, 320, 1);

    // Through the Compare tab, which opens on the newest variant (IC8 enters through a card)
    await page.goto(imageUrl);
    await waitReady(page);
    await page.getByRole('tab', { name: 'Compare' }).click();
    const first = page.getByRole('button', { name: /640x480 WEBP/ });
    const second = page.getByRole('button', { name: /320x240 WEBP/ });
    await first.click();
    await expect(first).toHaveClass(/Mui-selected/);
    await expect(second).not.toHaveClass(/Mui-selected/);
    const processed = page.getByRole('img', { name: 'Processed' });
    const firstSrc = await processed.getAttribute('src');
    expect(firstSrc).toBeTruthy();
    const row = (label: string) =>
      page.getByRole('listitem').filter({ has: page.getByText(label, { exact: true }) }).first();
    await expect(row('Dimensions')).toContainText('640x480', { timeout: 10_000 });

    await second.click();
    await expect(second).toHaveClass(/Mui-selected/);
    await expect(first).not.toHaveClass(/Mui-selected/);
    await expect(processed).not.toHaveAttribute('src', firstSrc!);
    await expect(row('Dimensions')).toContainText('320x240', { timeout: 10_000 });
    assertNoErrors();
  });

  // The Variants tab's cards come from their own outputs request, and the page makes another for the Compare tab. A
  // click on a card's Compare before the page's request answers must keep that card's variant, not the newest one.
  test('IC8: Compare on the second card, clicked straight after opening Variants, compares that variant', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await page.setViewportSize({ width: 1600, height: 900 });
    const OUTPUTS = /\/api\/v1\/images\/[0-9a-f-]{36}\/outputs\/$/;

    // The first outputs request (the cards') goes through. Every later one (the page's own, and React StrictMode's
    // second run of the cards' in dev) waits for the click, then is answered one at a time in the order it was made,
    // so the page's request made before the click lands before any made after it. A request the route can't answer
    // is recorded and aborted, so it can't hold up the ones after it.
    let made = 0;
    const unanswered: string[] = [];
    let clicked!: () => void;
    let previous = new Promise<void>((resolve) => (clicked = resolve));
    await page.route(OUTPUTS, (route: Route) => {
      made += 1;
      if (made === 1) return route.fallback();
      previous = previous.then(async () => {
        try {
          await route.fulfill(await fetchRoute(route));
        } catch (err) {
          unanswered.push(`${route.request().url()}: ${String(err)}`);
          await route.abort().catch((abortErr: unknown) => unanswered.push(`abort: ${String(abortErr)}`));
        }
      });
      return previous;
    });

    await page.goto(imageUrl);
    await waitReady(page);
    await page.getByRole('tab', { name: 'Variants' }).click();
    // Newest first: the second run's 320x240, then the first run's 640x480
    const cards = page.locator('.MuiCard-root');
    await expect(cards).toHaveCount(2, { timeout: 15_000 });
    await expect(cards.nth(0)).toContainText('320x240 - WEBP');
    await expect(cards.nth(1)).toContainText('640x480 - WEBP');
    await expect.poll(() => made).toBeGreaterThan(1);
    await cards.nth(1).getByRole('button', { name: /^Compare .* with original$/ }).click();
    clicked();

    try {
      await expect(page.getByRole('tab', { name: 'Compare' })).toHaveAttribute('aria-selected', 'true');
      // The pane lists the variants once the page's own request has answered
      await expect(page.getByRole('button', { name: /640x480 WEBP/ })).toHaveClass(/Mui-selected/, {
        timeout: 15_000,
      });
      await expect(page.getByRole('button', { name: /320x240 WEBP/ })).not.toHaveClass(/Mui-selected/);
      const row = (label: string) =>
        page.getByRole('listitem').filter({ has: page.getByText(label, { exact: true }) }).first();
      await expect(row('Dimensions')).toContainText('640x480', { timeout: 10_000 });
    } finally {
      // A request the route couldn't answer explains a failure above better than the assertion that timed out, so
      // this one is reported instead of it.
      expect(unanswered, 'outputs requests the route could not answer').toEqual([]);
    }

    await page.unroute(OUTPUTS);
    assertNoErrors();
  });
});
