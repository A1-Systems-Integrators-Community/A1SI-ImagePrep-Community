// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for sidebar navigation.
 *
 * Covers where the app opens (the library), the sidebar links, Settings and the sidebar's own button, and the
 * highlighted item for the current route.
 *
 * Independent tests — no shared state between tests.
 * Zero mocks — all interactions hit the real UI.
 */
import { test, expect } from './helpers/fixtures';
import { trackConsoleErrors, waitReady, navigateViaSidebar } from './helpers/page-helpers';
import { createBatchViaApi, createFolderViaApi, resetUserData } from './helpers/data';


test.beforeAll(async () => {
  await resetUserData();
});
test.describe('Sidebar navigation', () => {
  test('NS1: Navigate to / — the app opens on the Images page', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);

    await page.goto('/');
    await waitReady(page);

    await expect(page).toHaveURL(/\/images$/);
    await expect(page.getByRole('heading', { name: 'Images', level: 1 })).toBeVisible({
      timeout: 10_000,
    });
    // The app opens on its library: no page before it, no bar above it
    await expect(page.getByRole('link', { name: /dashboard/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /dashboard|user menu|toggle navigation menu/i })).toHaveCount(0);
    await expect(page.getByRole('banner')).toHaveCount(0);

    assertNoErrors();
  });

  test('NS2: Click "Images" in sidebar — verify /images loads', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);

    await page.goto('/batches');
    await waitReady(page);

    await navigateViaSidebar(page, 'Images');

    await expect(page).toHaveURL(/\/images/);
    await expect(page.getByRole('heading', { name: /Images/i }).first()).toBeVisible({
      timeout: 10_000,
    });

    assertNoErrors();
  });

  test('NS3: Click "Batches" in sidebar — verify /batches loads', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);

    await page.goto('/');
    await waitReady(page);

    await navigateViaSidebar(page, 'Batches');

    await expect(page).toHaveURL(/\/batches/);
    await expect(page.getByRole('heading', { name: /Batches/i }).first()).toBeVisible({
      timeout: 10_000,
    });

    assertNoErrors();
  });

  test('NS5: "Settings" in the sidebar opens the Settings dialog over the page', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);

    await page.goto('/batches');
    await waitReady(page);

    await page.getByRole('button', { name: 'Settings' }).click();
    const dialog = page.getByRole('dialog', { name: 'Settings' });
    await expect(dialog).toBeVisible();
    await expect(page).toHaveURL(/\/batches$/);
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();

    assertNoErrors();
  });

  test('NS6: the sidebar button narrows the sidebar to its icons and back', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);

    await page.goto('/images');
    await waitReady(page);

    await expect(page.getByText('Library', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Toggle sidebar' }).click();
    await expect(page.getByText('Library', { exact: true })).toHaveCount(0);
    // Every item stays reachable by name
    await expect(page.getByRole('button', { name: 'Batches' })).toBeVisible();
    await page.getByRole('button', { name: 'Toggle sidebar' }).click();
    await expect(page.getByText('Library', { exact: true })).toBeVisible();

    assertNoErrors();
  });

  test('NS7: Verify active sidebar item is highlighted for current route', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);

    await page.goto('/images');
    await waitReady(page);

    // Layout.tsx sets aria-current="page" on the active ListItemButton. Use
    // the role-based locator to scope to the sidebar nav and let Playwright
    // retry the visibility assertion (so HMR/render races don't fail us).
    // We exclude the user-menu button which also has accessible name "Images"
    // in its tooltip on some pages by filtering on listitem ancestors.
    const sidebar = page.locator('.MuiDrawer-paper, nav, [role="navigation"]').first();
    const imagesItem = sidebar
      .locator('.MuiListItemButton-root')
      .filter({ hasText: 'Images' })
      .first();
    await expect(imagesItem).toHaveAttribute('aria-current', 'page', { timeout: 5_000 });

    // Navigate to Batches and verify it becomes active
    await navigateViaSidebar(page, 'Batches');

    const batchesItem = sidebar
      .locator('.MuiListItemButton-root')
      .filter({ hasText: 'Batches' })
      .first();
    await expect(batchesItem).toHaveAttribute('aria-current', 'page', { timeout: 5_000 });

    assertNoErrors();
  });

  test('NS8: folders and the newest batches are in the sidebar, and open their pages', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await resetUserData();
    const folder = `Side-${Date.now()}`;
    const batch = `Lot-${Date.now()}`;
    await createFolderViaApi(folder);
    const batchId = await createBatchViaApi(batch);

    await page.goto('/batches');
    await waitReady(page);
    const folders = page.getByRole('region', { name: 'Folders' });
    const batches = page.getByRole('region', { name: 'Batches' });

    // A batch opens its own page, and is marked there
    await batches.getByRole('button', { name: batch }).click();
    await expect(page).toHaveURL(new RegExp(`/batches/${batchId}$`));
    await expect(batches.getByRole('button', { name: batch })).toHaveAttribute('aria-current', 'page');

    // A folder opens the library inside it: the breadcrumb says so, and the folder is marked
    await folders.getByRole('button', { name: folder, exact: true }).click();
    await expect(page).toHaveURL(/\/images$/);
    await expect(page.locator('nav.MuiBreadcrumbs-root').getByRole('listitem')).toHaveText(['Images', folder], {
      timeout: 10_000,
    });
    await expect(folders.getByRole('button', { name: folder, exact: true })).toHaveAttribute('aria-current', 'page');
    // The status bar says where we are
    await expect(page.getByRole('contentinfo')).toContainText(folder);

    // The Images row is the library's top again
    await navigateViaSidebar(page, 'Images');
    await expect(page.locator('nav.MuiBreadcrumbs-root').getByRole('listitem')).toHaveText(['Images']);
    await expect(page.getByRole('contentinfo')).toContainText('Library');

    assertNoErrors();
  });

  test('a contrast theme still shows where you are, and less motion means none', async ({ page }) => {
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    await page.goto('/images');
    await waitReady(page);
    const style = (name: string, property: string) =>
      page
        .getByRole('navigation')
        .getByRole('button', { name, exact: true })
        .first()
        .evaluate((row, wanted) => getComputedStyle(row).getPropertyValue(wanted), property);
    // Windows replaces every background, so the open page's row has the system's own colour for what is selected
    const highlight = await page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement('div'));
      probe.style.cssText = 'forced-color-adjust: none; background-color: Highlight';
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    expect(await style('Images', 'background-color')).toBe(highlight);
    expect(await style('Batches', 'background-color')).not.toBe(highlight);
    expect(await style('Images', 'transition-duration')).toBe('0s');
  });
});
