// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for tags on an image (the AttributePanel on ImageView), with one image: create a new tag through
 * "+ Create" and the Create Tag dialog (name and colour), add an existing tag from the autocomplete, remove a
 * tag, and read the result back after a reload. The file information and EXIF panels are in
 * image-detail-features.spec.ts.
 *
 * Serial: the tests share the image and its tags. No route stubs; TM4 creates its existing tag over REST.
 */
import { test, expect } from './helpers/fixtures';
import { createTag, resetUserData } from './helpers/data';
import { goToImages, openFirstImage, trackConsoleErrors, importFiles } from './helpers/page-helpers';
import { FIXTURES } from './helpers/test-image';

test.beforeAll(async () => {
  await resetUserData();
});

test.describe.serial('Tag management on images', () => {
  const ts = Date.now();
  const TAG_NAME = `e2e-tag-${ts}`;
  const EXISTING_TAG = `e2e-existing-${ts}`;
  // Brand secondary; the chip shows the tag's own colour
  const TAG_COLOR = '#056da8';

  test('TM1: A new image has no tags', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await importFiles(page, [FIXTURES.jpeg]);
    await openFirstImage(page);

    await expect(page.getByRole('button', { name: 'Add tag' })).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('No tags', { exact: true })).toBeVisible();
    assertNoErrors();
  });

  test('TM2: Typing a new name offers "+ Create"', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await openFirstImage(page);

    await page.getByRole('button', { name: 'Add tag' }).click();
    await page.locator('.MuiAutocomplete-root input').fill(TAG_NAME);
    await expect(page.getByRole('option', { name: `+ Create "${TAG_NAME}"` })).toBeVisible({ timeout: 5_000 });
    assertNoErrors();
  });

  test('TM3: Create opens the Create Tag dialog; the new tag lands on the image in its colour', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await openFirstImage(page);

    await page.getByRole('button', { name: 'Add tag' }).click();
    await page.locator('.MuiAutocomplete-root input').fill(TAG_NAME);
    await page.getByRole('option', { name: `+ Create "${TAG_NAME}"` }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: 'Create Tag' })).toBeVisible();
    await expect(dialog.getByLabel('Tag Name')).toHaveValue(TAG_NAME);
    // Twelve named swatches, Grey chosen by default; choosing another moves the pressed state
    const swatches = dialog.getByRole('group', { name: 'Select a color' });
    await expect(swatches.getByRole('button')).toHaveCount(12);
    await expect(swatches.getByRole('button', { name: 'Grey' })).toHaveAttribute('aria-pressed', 'true');
    await swatches.getByRole('button', { name: 'Teal' }).click();
    await expect(swatches.getByRole('button', { name: 'Teal' })).toHaveAttribute('aria-pressed', 'true');
    await expect(swatches.getByRole('button', { name: 'Grey' })).toHaveAttribute('aria-pressed', 'false');
    // A custom colour replaces the swatch, and the tag keeps it
    await dialog.getByLabel('Custom color').fill(TAG_COLOR);
    await expect(swatches.getByRole('button', { pressed: true })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Create' }).click();
    await expect(dialog).toBeHidden({ timeout: 5_000 });

    const chip = page.getByRole('button', { name: `Remove tag ${TAG_NAME}` });
    await expect(chip).toBeVisible({ timeout: 10_000 });
    await expect(chip).toHaveCSS('background-color', 'rgb(5, 109, 168)');
    await expect(page.getByText('No tags', { exact: true })).toHaveCount(0);
    assertNoErrors();
  });

  test('TM4: Add an existing tag from the autocomplete', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    // resetUserData() wiped the org's tags, so create the one to pick
    await createTag(EXISTING_TAG, '#1c3856');
    await goToImages(page);
    await openFirstImage(page);

    await page.getByRole('button', { name: 'Add tag' }).click();
    await page.locator('.MuiAutocomplete-root input').fill(EXISTING_TAG);

    // An existing tag is offered as itself, not as "+ Create" (the option renders the name twice: swatch label
    // and text, so its accessible name isn't exactly the tag's)
    const option = page.getByRole('option', { name: EXISTING_TAG });
    await expect(option).toHaveCount(1, { timeout: 5_000 });
    await expect(option).not.toContainText('Create');
    await option.click();
    await expect(page.getByRole('button', { name: `Remove tag ${EXISTING_TAG}` })).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByRole('button', { name: `Remove tag ${TAG_NAME}` })).toBeVisible();
    assertNoErrors();
  });

  test('TM5: Removing a tag takes only that chip away', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await openFirstImage(page);

    const chip = page.getByRole('button', { name: `Remove tag ${TAG_NAME}` });
    await expect(chip).toBeVisible({ timeout: 10_000 });
    await chip.locator('.MuiChip-deleteIcon').click();

    await expect(chip).toHaveCount(0, { timeout: 10_000 });
    await expect(page.getByRole('button', { name: `Remove tag ${EXISTING_TAG}` })).toBeVisible();
    assertNoErrors();
  });

  test('TM6: After a reload the image keeps exactly the remaining tag', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await openFirstImage(page);

    // Read back from the server: TM5's removal persisted, TM4's tag is still there
    const tagChips = page.getByRole('button', { name: /^Remove tag / });
    await expect(tagChips).toHaveCount(1, { timeout: 10_000 });
    await expect(tagChips).toHaveAccessibleName(`Remove tag ${EXISTING_TAG}`);
    assertNoErrors();
  });
});
