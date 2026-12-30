// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Smoke tests: every authenticated page renders its heading with no console error, no uncaught page error and
 * no API response of 500 or above.
 *
 * Each page signs in silently: global setup leaves an account without a password. No route stubs.
 */
import { test, expect } from './helpers/fixtures';
import { resetUserData } from './helpers/data';
import { trackConsoleErrors, waitReady } from './helpers/page-helpers';

test.beforeAll(async () => {
  await resetUserData();
});

// Uncaught page errors and server errors from the API fail the test that caused them
let pageErrors: string[];
let serverErrors: string[];

test.beforeEach(async ({ page }) => {
  pageErrors = [];
  serverErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('response', (res) => {
    if (res.url().includes('/api/v1/') && res.status() >= 500) {
      serverErrors.push(`${res.status()} ${res.request().method()} ${res.url().split('?')[0]}`);
    }
  });
});

test.afterEach(async () => {
  expect(pageErrors, `Uncaught page errors: ${pageErrors.join('; ')}`).toHaveLength(0);
  expect(serverErrors, `API server errors: ${serverErrors.join('; ')}`).toHaveLength(0);
});

const PAGES = [
  { path: '/images', heading: 'Images' },
  { path: '/batches', heading: 'Batches' },
];

test.describe('Smoke tests', () => {
  for (const pg of PAGES) {
    test(`${pg.heading} (${pg.path}) renders with no console errors`, async ({ page }) => {
      const assertNoConsoleErrors = trackConsoleErrors(page);
      await page.goto(pg.path);
      await waitReady(page);
      await expect(page.getByRole('heading', { name: pg.heading, level: 1 })).toBeVisible();
      assertNoConsoleErrors();
    });
  }
});
