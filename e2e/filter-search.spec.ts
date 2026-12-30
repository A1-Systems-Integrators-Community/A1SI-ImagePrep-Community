// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for the search box and the Filters panel on /images, with three images (test-photo.jpg, test-image.png,
 * test-landscape.png). The Images page sends every filter to the backend, so each test
 * asserts the filtered count and which images remain: search, content type, the From and To dates, Clear Filters,
 * the Tags filter (one tag, two tags), the filters combined, and the AI score range against scores the API computes.
 *
 * Serial: the tests share the three images; FS7 tags them and FS9 scores them over REST. No route stubs.
 */
import { test, expect, type Page } from './helpers/fixtures';
import { createTag, listImagesViaApi, resetUserData, scoreImageViaApi, setImageTags } from './helpers/data';
import { expectLibraryCount, goToImages, trackConsoleErrors, importFiles } from './helpers/page-helpers';
import { FIXTURES } from './helpers/test-image';

test.beforeAll(async () => {
  await resetUserData();
});

/** A local calendar day as YYYY-MM-DD, the value of a date input (the filter uses local-day bounds). */
function localDay(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Make a filter change and wait for the list request it triggers, so the count asserted next is its result. */
async function refetchAfter(page: Page, change: () => Promise<void>): Promise<void> {
  const listed = page.waitForResponse(
    (res) => res.request().method() === 'GET' && /\/api\/v1\/images\/\?/.test(res.url()) && res.ok(),
  );
  await change();
  await listed;
}

/** The search box in the page's toolbar. */
function searchBox(page: Page) {
  return page.getByRole('searchbox', { name: 'Search images' });
}

/** The panel under the Filters button: type, score, tags and dates. While it is open the page behind it is hidden. */
function filtersPanel(page: Page) {
  return page.getByRole('dialog', { name: 'Filters' });
}

async function openFilters(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await expect(filtersPanel(page)).toBeVisible();
}

async function closeFilters(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(filtersPanel(page)).toBeHidden();
}

/** The content-type select (its accessible name is "Type" plus the chosen value). */
function typeSelect(page: Page) {
  return filtersPanel(page).getByRole('combobox', { name: /^Type\b/ });
}

function tagsInput(page: Page) {
  return filtersPanel(page).getByRole('combobox', { name: 'Tags' });
}

/** Add a tag to the Tags filter and wait for the list request it triggers. */
async function addTagFilter(page: Page, name: string): Promise<void> {
  await openFilters(page);
  await tagsInput(page).click();
  await tagsInput(page).fill(name);
  await refetchAfter(page, () => page.getByRole('option', { name, exact: true }).click());
  await closeFilters(page);
}

async function chooseType(page: Page, label: string): Promise<void> {
  await openFilters(page);
  await typeSelect(page).click();
  await page.getByRole('option', { name: label, exact: true }).click();
  await closeFilters(page);
}

/** Set a date field of the panel and wait for the list request it triggers. */
async function setDate(page: Page, label: 'From' | 'To', value: string): Promise<void> {
  await openFilters(page);
  await refetchAfter(page, () => filtersPanel(page).getByLabel(label, { exact: true }).fill(value));
  await closeFilters(page);
}

test.describe.serial('Filter and search', () => {
  const ts = Date.now();
  // WARM on the JPEG and one PNG, COOL on the other PNG
  const WARM = `e2e-warm-${ts}`;
  const COOL = `e2e-cool-${ts}`;

  test('FS1: Import a JPEG and two PNGs', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await importFiles(page, [FIXTURES.jpeg, FIXTURES.png, FIXTURES.landscape]);
    await expectLibraryCount(page, 3);
    assertNoErrors();
  });

  test('FS2: Search narrows to the matching file name, and clearing it restores all three', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    const search = searchBox(page);

    await search.fill('test-photo');
    // The toolbar is chrome you can't select, but a field in it is still a field: its text can be
    await search.dblclick();
    expect(await search.evaluate((el: HTMLInputElement) => el.selectionEnd! - el.selectionStart!)).toBeGreaterThan(0);
    await expectLibraryCount(page, 1, 10_000);
    await expect(page.getByRole('img', { name: 'test-photo.jpg' })).toBeVisible();

    await search.clear();
    await expectLibraryCount(page, 3, 10_000);
    assertNoErrors();
  });

  test('FS3: The Type select offers every accepted format', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);

    await openFilters(page);
    await typeSelect(page).click();
    await expect(page.getByRole('option')).toHaveText(['All types', 'JPEG', 'PNG', 'WebP', 'AVIF', 'TIFF']);
    await page.keyboard.press('Escape');
    await closeFilters(page);
    assertNoErrors();
  });

  test('FS4: Type JPEG shows the JPEG, PNG the two PNGs, and All types all three', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);

    await chooseType(page, 'JPEG');
    await expectLibraryCount(page, 1, 10_000);
    await expect(page.getByRole('img', { name: 'test-photo.jpg' })).toBeVisible();

    await chooseType(page, 'PNG');
    await expectLibraryCount(page, 2, 10_000);
    await expect(page.getByRole('img', { name: 'test-photo.jpg' })).toHaveCount(0);

    await chooseType(page, 'All types');
    await expectLibraryCount(page, 3, 10_000);
    assertNoErrors();
  });

  test('FS5: From and To bound the import day', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);

    // FS1 imported all three today. Every step waits for its own list request, and the count changes at each
    // step except the clear, which must keep all three.
    await setDate(page, 'From', localDay(1));
    await expectLibraryCount(page, 0, 10_000);
    await setDate(page, 'From', localDay(0));
    await expectLibraryCount(page, 3, 10_000);
    await setDate(page, 'From', '');
    await expectLibraryCount(page, 3, 10_000);
    await setDate(page, 'To', localDay(-1));
    await expectLibraryCount(page, 0, 10_000);
    await setDate(page, 'To', localDay(0));
    await expectLibraryCount(page, 3, 10_000);
    assertNoErrors();
  });

  test('FS6: Clear Filters resets search, type and dates together', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    const search = searchBox(page);
    const clearFilters = page.getByRole('button', { name: 'Clear Filters' });
    await expect(clearFilters).toHaveCount(0);

    await search.fill('test');
    await chooseType(page, 'JPEG');
    await setDate(page, 'From', localDay(0));
    await expectLibraryCount(page, 1, 10_000);

    await clearFilters.click();
    await expectLibraryCount(page, 3, 10_000);
    await expect(search).toHaveValue('');
    await expect(clearFilters).toHaveCount(0);
    await openFilters(page);
    await expect(filtersPanel(page).getByLabel('From', { exact: true })).toHaveValue('');
    // An empty type renders as MUI's empty placeholder (a zero-width space), not as "All types"
    await expect(typeSelect(page)).not.toContainText('JPEG');
    await closeFilters(page);
    assertNoErrors();
  });

  test('FS7: The Tags filter shows the images carrying a tag, and either of two tags', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    const byName = Object.fromEntries((await listImagesViaApi()).map((i) => [i.filename, i.id]));
    const warm = await createTag(WARM);
    const cool = await createTag(COOL);
    await setImageTags(byName['test-photo.jpg'], [warm]);
    await setImageTags(byName['test-image.png'], [warm]);
    await setImageTags(byName['test-landscape.png'], [cool]);
    await goToImages(page);
    await expectLibraryCount(page, 3);

    await addTagFilter(page, WARM);
    await expectLibraryCount(page, 2, 10_000);
    await expect(page.getByRole('img', { name: 'test-landscape.png' })).toHaveCount(0);

    // Two tags match an image carrying either
    await addTagFilter(page, COOL);
    await expectLibraryCount(page, 3, 10_000);

    // Backspace in the empty input removes the last tag (COOL)
    await openFilters(page);
    await tagsInput(page).focus();
    await refetchAfter(page, () => tagsInput(page).press('Backspace'));
    await closeFilters(page);
    await expectLibraryCount(page, 2, 10_000);
    assertNoErrors();
  });

  test('FS8: Tag, type and search combine, and Clear Filters drops them all', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    const search = searchBox(page);

    await addTagFilter(page, WARM);
    await expectLibraryCount(page, 2, 10_000);
    await chooseType(page, 'PNG');
    // WARM and PNG: only test-image.png
    await expectLibraryCount(page, 1, 10_000);
    await expect(page.getByRole('img', { name: 'test-image.png' })).toBeVisible();

    await refetchAfter(page, () => search.fill('landscape'));
    await expectLibraryCount(page, 0, 10_000);

    await page.getByRole('button', { name: 'Clear Filters' }).click();
    await expectLibraryCount(page, 3, 10_000);
    await expect(page.getByRole('button', { name: WARM })).toHaveCount(0);
    assertNoErrors();
  });

  test('FS9: The AI score range keeps only the images scored inside it', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    const scores = await Promise.all((await listImagesViaApi()).map((i) => scoreImageViaApi(i.id)));
    expect(scores).toHaveLength(3);
    // The lowest 0.05 step above the lowest score, so at least one image drops out
    const steps = Math.floor(Math.min(...scores) / 0.05) + 1;
    const min = Number((steps * 0.05).toFixed(2));
    const expected = scores.filter((s) => s >= min).length;
    expect(expected, `scores ${scores.join(', ')} against ${min}`).toBeLessThan(3);

    await goToImages(page);
    await expectLibraryCount(page, 3);
    await openFilters(page);
    const minThumb = filtersPanel(page).getByRole('slider', { name: 'AI score range filter' }).first();
    await minThumb.focus();
    const filtered = page.waitForResponse((res) => {
      const url = new URL(res.url());
      return url.pathname === '/api/v1/images/' && Math.abs(Number(url.searchParams.get('ai_score_min')) - min) < 1e-9;
    }, { timeout: 10_000 });
    for (let i = 0; i < steps; i++) await page.keyboard.press('ArrowRight');
    await filtered;
    await closeFilters(page);
    await expectLibraryCount(page, expected, 10_000);

    await page.getByRole('button', { name: 'Clear Filters' }).click();
    await expectLibraryCount(page, 3, 10_000);
    assertNoErrors();
  });
});
