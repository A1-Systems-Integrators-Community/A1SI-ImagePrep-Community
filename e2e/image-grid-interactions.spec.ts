// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for the image library grid on /images, with three images:
 * - views: grid (the default), list with sortable Filename and Size columns, icon with its size slider;
 * - signed thumbnail links (`?sig=`, never a token) that load without a 401 or 429;
 * - selection: click, Shift-click range, Ctrl/Cmd-click, the "Delete N selected" count;
 * - dragging an image onto a folder moves it;
 * - Select All and bulk delete empty the library.
 *
 * Serial: the tests share the three images. No route stubs.
 */
import { test, expect, type Page } from './helpers/fixtures';
import {
  expectLibraryCount,
  goToImages,
  trackConsoleErrors,
  importFiles,
} from './helpers/page-helpers';
import { FIXTURES } from './helpers/test-image';
import { resetUserData } from './helpers/data';

test.beforeAll(async () => {
  await resetUserData();
});

const isMac = process.platform === 'darwin';
const ctrlOrCmd = isMac ? 'Meta' : 'Control';

/** Image cards only (folder cards have no image thumbnail). */
function imageCards(page: Page) {
  return page.locator('.MuiCard-root').filter({ has: page.locator('img[src*="/api/v1/images/"]') });
}

async function switchView(page: Page, view: 'Grid view' | 'List view' | 'Icon view'): Promise<void> {
  const button = page.getByRole('button', { name: view });
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
}

// The three images sort differently by name and by size: test-image.png (334 B), test-photo.jpg (26 KB),
// test-square.png (8.6 KB)
const BY_NAME = [/test-image\.png/, /test-photo\.jpg/, /test-square\.png/];
const BY_SIZE = [/test-image\.png/, /test-square\.png/, /test-photo\.jpg/];

test.describe.serial('Image grid interactions', () => {
  test('IG1: Import 3 test images with different formats', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await expectLibraryCount(page, 0);

    await importFiles(page, [FIXTURES.jpeg, FIXTURES.png, FIXTURES.square]);
    await expectLibraryCount(page, 3);
    assertNoErrors();
  });

  test('IG2: Grid view is the default and shows one card per image', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);

    await expect(page.getByRole('button', { name: 'Grid view' })).toHaveAttribute('aria-pressed', 'true');
    await expect(imageCards(page)).toHaveCount(3, { timeout: 10_000 });
    assertNoErrors();
  });

  test('IG3: List view shows a table with Filename, Dimensions, Size and Added', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await switchView(page, 'List view');

    for (const header of ['Filename', 'Dimensions', 'Size', 'Added']) {
      await expect(page.getByRole('columnheader', { name: header })).toBeVisible();
    }
    await expect(page.locator('tbody tr')).toHaveCount(3);
    assertNoErrors();
  });

  test('IG4: The Filename header sorts ascending, then descending', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await switchView(page, 'List view');
    const header = page.getByRole('columnheader', { name: 'Filename' });
    const rows = page.locator('tbody tr');

    await header.getByRole('button').click();
    await expect(header).toHaveAttribute('aria-sort', 'ascending');
    await expect(rows).toHaveText(BY_NAME);

    await header.getByRole('button').click();
    await expect(header).toHaveAttribute('aria-sort', 'descending');
    await expect(rows).toHaveText([...BY_NAME].reverse());
    assertNoErrors();
  });

  test('IG5: The Size header sorts by file size, not by name', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await switchView(page, 'List view');
    const header = page.getByRole('columnheader', { name: 'Size' });

    await header.getByRole('button').click();
    await expect(header).toHaveAttribute('aria-sort', 'ascending');
    await expect(page.locator('tbody tr')).toHaveText(BY_SIZE);
    assertNoErrors();
  });

  test('IG6: Icon view shows the size slider and the thumbnails', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await switchView(page, 'Icon view');

    await expect(page.getByRole('slider', { name: 'Icon size' })).toBeVisible();
    await expect(imageCards(page)).toHaveCount(3);
    assertNoErrors();
  });

  test('IG7: The icon size slider resizes the cards', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    // The slider exists only in icon view (the view mode isn't kept across page loads)
    await switchView(page, 'Icon view');
    const slider = page.getByRole('slider', { name: 'Icon size' });

    // Cards start at 200 px; End moves the slider to its maximum, 400 px
    const firstCard = imageCards(page).first();
    await expect(firstCard).toBeVisible();
    expect((await firstCard.boundingBox())?.width ?? 0).toBeCloseTo(200, 0);

    await slider.focus();
    await page.keyboard.press('End');
    await expect(slider).toHaveAttribute('aria-valuenow', '400');
    await expect
      .poll(async () => (await firstCard.boundingBox())?.width ?? 0, { timeout: 5_000 })
      .toBeCloseTo(400, 0);
    assertNoErrors();
  });

  test('IG8: Grid view after list view brings the cards back', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await switchView(page, 'List view');
    await expect(page.locator('tbody tr')).toHaveCount(3);

    await switchView(page, 'Grid view');
    await expect(page.locator('table')).toHaveCount(0);
    await expect(imageCards(page)).toHaveCount(3);
    assertNoErrors();
  });

  test('IG-SL: Thumbnails carry a signed ?sig= link, never a token, and load without 401/429', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    const fileErrors: string[] = [];
    page.on('response', (res) => {
      if (res.url().includes('/file/') && [401, 403, 429].includes(res.status())) {
        fileErrors.push(`${res.status()} ${res.url().split('?')[0]}`);
      }
    });
    await goToImages(page);

    const thumbs = page.locator('img[src*="/api/v1/images/"]');
    await expect(thumbs).toHaveCount(3, { timeout: 10_000 });
    for (const src of await thumbs.evaluateAll((els) => els.map((el) => el.getAttribute('src') ?? ''))) {
      expect(src).toContain('sig=');
      expect(src).not.toContain('token=');
    }
    // Every thumbnail decoded (a failed load leaves naturalWidth 0)
    await expect
      .poll(() => thumbs.evaluateAll((els) => els.filter((el) => (el as HTMLImageElement).naturalWidth > 0).length))
      .toBe(3);
    expect(fileErrors, `image file errors: ${fileErrors.join(', ')}`).toHaveLength(0);
    assertNoErrors();
  });

  test('IG9: Click, then Shift-click the last card selects the range', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    const cards = imageCards(page);
    await expect(cards).toHaveCount(3, { timeout: 10_000 });

    await cards.first().click();
    await expect(page.getByRole('button', { name: 'Delete 1 selected' })).toBeVisible();
    await cards.last().click({ modifiers: ['Shift'] });
    await expect(page.getByRole('button', { name: 'Delete 3 selected' })).toBeVisible();
    assertNoErrors();
  });

  test('IG10: Ctrl/Cmd-click adds a single card to the selection', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    const cards = imageCards(page);
    await expect(cards).toHaveCount(3, { timeout: 10_000 });

    await cards.first().click();
    await cards.nth(1).click({ modifiers: [ctrlOrCmd] });
    await expect(page.getByRole('button', { name: 'Delete 2 selected' })).toBeVisible();
    await expect(cards.nth(2).getByRole('checkbox')).not.toBeChecked();
    assertNoErrors();
  });

  test('IG11: One click selects exactly that image', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    const cards = imageCards(page);
    await expect(cards).toHaveCount(3, { timeout: 10_000 });

    await cards.nth(1).click();
    await expect(cards.nth(1).getByRole('checkbox')).toBeChecked();
    await expect(page.getByRole('button', { name: 'Delete 1 selected' })).toBeVisible();
    assertNoErrors();
  });

  test('IG-INSP: The one selected image shows its details beside the list; several show none; the toggle hides it', async ({
    page,
  }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    const cards = imageCards(page);
    await expect(cards).toHaveCount(3, { timeout: 10_000 });
    const details = page.getByRole('heading', { name: 'Details' });
    await expect(details).toHaveCount(0);

    // One image: its file information, and the status bar says it is selected
    await cards.nth(0).click();
    await expect(details).toBeVisible();
    const filename = (await cards.nth(0).innerText()).split('\n')[0].trim();
    // In the panel itself, not the card that shows the same name
    await expect(page.locator('.MuiDrawer-paper').getByText(filename, { exact: true })).toBeVisible();
    await expect(page.getByRole('contentinfo')).toContainText('1 selected');

    // A second one: there is no single image to show
    await cards.nth(1).click({ modifiers: [ctrlOrCmd] });
    await expect(page.getByRole('button', { name: 'Delete 2 selected' })).toBeVisible();
    await expect(details).toHaveCount(0);

    // Back to one, then the toggle hides the panel for good, and shows it again
    await cards.nth(2).click();
    await expect(details).toBeVisible();
    const toggle = page.getByRole('button', { name: 'Toggle details panel' });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await expect(details).toHaveCount(0);
    await toggle.click();
    await expect(details).toBeVisible();
    assertNoErrors();
  });

  test('IG-DD: Dragging an image onto a folder moves it there', async ({ page }) => {
    test.setTimeout(60_000);
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await expectLibraryCount(page, 3);

    const folderName = `DD-Target-${Date.now()}`;
    await page.getByRole('button', { name: 'New Folder' }).click();
    const folderDialog = page.getByRole('dialog');
    await folderDialog.getByLabel(/Folder Name/i).fill(folderName);
    await folderDialog.getByRole('button', { name: /^Create$/i }).click();
    await expect(folderDialog).toBeHidden({ timeout: 10_000 });
    const folderCard = page.locator('.MuiCard-root').filter({ hasText: folderName });
    await expect(folderCard).toBeVisible({ timeout: 10_000 });

    // dnd-kit's mouse sensor activates after 8 px, so move in steps rather than jumping
    const sourceBox = await imageCards(page).first().boundingBox();
    const targetBox = await folderCard.boundingBox();
    expect(sourceBox && targetBox, 'image and folder cards are laid out').toBeTruthy();
    await page.mouse.move(sourceBox!.x + sourceBox!.width / 2, sourceBox!.y + sourceBox!.height / 2);
    await page.mouse.down();
    await page.mouse.move(targetBox!.x + targetBox!.width / 2, targetBox!.y + targetBox!.height / 2, {
      steps: 20,
    });
    await page.mouse.up();

    await expect(page.getByText('Moved 1 image(s)')).toBeVisible({ timeout: 10_000 });
    await expectLibraryCount(page, 2);
    // Inside the folder the subtitle drops "in your library"
    await folderCard.dblclick();
    await expect(page.getByText('1 images', { exact: true })).toBeVisible({ timeout: 10_000 });
    assertNoErrors();
  });

  test('IG12: Select All and bulk delete empty the library root', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await expectLibraryCount(page, 2);

    await page.getByRole('button', { name: 'Select All (2)' }).click();
    await page.getByRole('button', { name: 'Delete 2 selected' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(
      'Delete 2 selected image(s)? They move to Recently deleted, where you can restore them for 30 days.',
    );
    await dialog.getByRole('button', { name: /^Delete$/ }).click();

    await expect(page.getByText('Deleted 2 image(s)')).toBeVisible({ timeout: 10_000 });
    await expectLibraryCount(page, 0);
    await expect(imageCards(page)).toHaveCount(0);
    assertNoErrors();
  });
});
