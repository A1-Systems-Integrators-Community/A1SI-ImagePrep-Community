// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for unknown routes and ids: an image or batch id that doesn't exist shows its "not found" state
 * with a way back, and an unknown path redirects to the library (App.tsx's catch-all route).
 *
 * Refused files (corrupt, empty, not an image) are in import.spec.ts. No route stubs.
 */
import { test, expect } from './helpers/fixtures';
import { trackConsoleErrors, waitReady } from './helpers/page-helpers';
import { resetUserData } from './helpers/data';

test.beforeAll(async () => {
  await resetUserData();
});

const MISSING_ID = '00000000-0000-0000-0000-000000000000';

test.describe('Error handling for unknown routes and ids', () => {
  test('EH1: an unknown image id shows "Image not found" and Go Back returns to /images', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await page.goto(`/images/${MISSING_ID}`);
    await waitReady(page);

    await expect(page.getByText('Image not found')).toBeVisible({ timeout: 10_000 });
    await page.getByRole('button', { name: 'Go Back' }).click();
    await expect(page).toHaveURL(/\/images$/);
    assertNoErrors();
  });

  test('EH2: an unknown batch id shows "Batch not found"', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await page.goto(`/batches/${MISSING_ID}`);
    await waitReady(page);

    await expect(page.getByText('Batch not found')).toBeVisible({ timeout: 10_000 });
    assertNoErrors();
  });

  test('EH3: an unknown path redirects to the library', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await page.goto('/nonexistent-page-that-does-not-exist');

    await expect(page).toHaveURL((url) => url.pathname === '/images');
    await expect(page.getByRole('heading', { name: 'Images', level: 1 })).toBeVisible();
    assertNoErrors();
  });
});
