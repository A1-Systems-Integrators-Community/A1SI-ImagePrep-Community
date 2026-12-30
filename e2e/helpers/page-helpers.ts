// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { type Page, expect } from '@playwright/test';
import { choose } from './shell';

/** Wait for page to finish loading */
export async function waitReady(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle');
}

/**
 * Track console errors; the returned function asserts there were none. `knownDefects` lets one test tolerate
 * a known defect, matched by its exact message; remove it with the fix.
 */
export function trackConsoleErrors(page: Page, knownDefects: RegExp[] = []): () => void {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (knownDefects.some((re) => re.test(text))) return;
      // Skip browser-internal noise that doesn't indicate an app crash:
      //   - favicon misses
      //   - React dev warnings
      //   - WebSocket / HMR connection chatter
      //   - net::ERR_ ... (network layer)
      //   - "Failed to load resource: ... 4xx/5xx" — these are intentional
      //     in error-handling specs (404 on nonexistent UUIDs) and surface as toasts. The app itself didn't error.
      if (
        text.includes('favicon') ||
        (text.includes('Warning:') && text.includes('React')) ||
        text.includes('WebSocket') ||
        text.includes('ws://') ||
        text.includes('wss://') ||
        text.includes('net::ERR_') ||
        text.includes('Failed to load resource')
      )
        return;
      errors.push(text);
    }
  });
  return () =>
    expect(errors, `Console errors:\n${errors.join('\n')}`).toHaveLength(0);
}

/** Navigate to Images page and wait for it to load */
export async function goToImages(page: Page): Promise<void> {
  await page.goto('/images');
  await waitReady(page);
  await expect(
    page.getByRole('heading', { name: /Images/i }).first(),
  ).toBeVisible({ timeout: 10_000 });
}

/**
 * Wait until the Images page's subtitle reports `n` images ("<n> images in your library" at the root; it counts
 * the loaded list, so it is exact below the 50-item page size).
 */
export async function expectLibraryCount(page: Page, n: number, timeout = 30_000): Promise<void> {
  await expect(page.getByText(`${n} images in your library`, { exact: true })).toBeVisible({ timeout });
}

/** What the result dialog says of an import that took everything. */
export function importedText(count: number): string {
  return `Imported ${count} ${count === 1 ? 'image' : 'images'}.`;
}

/** "Import images…" on the Images page with these files picked; the result dialog is left open. */
export async function pickImages(page: Page, filePaths: string[]): Promise<void> {
  choose(page, { files: filePaths });
  await page.getByRole('button', { name: 'Import images…' }).click();
}

export async function closeResult(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'Import images' });
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
}

/** Import files on the Images page, see the result and close it. */
export async function importFiles(page: Page, filePaths: string[]): Promise<void> {
  await pickImages(page, filePaths);
  await expect(page.getByText(importedText(filePaths.length))).toBeVisible({ timeout: 30_000 });
  await closeResult(page);
}

/** Double-click the first image card (not folder) to navigate to ImageView */
export async function openFirstImage(page: Page): Promise<void> {
  const imageThumb = page.locator('img[src*="/api/v1/images/"]').first();
  await expect(imageThumb).toBeVisible({ timeout: 10_000 });
  const card = imageThumb.locator(
    'xpath=ancestor::div[contains(@class, "MuiCard-root")]',
  );
  await card.dblclick();
  await page.waitForURL(/\/images\/[a-f0-9-]+/, { timeout: 10_000 });
  // The URL changes before the image page has loaded, and until then the library (whose details panel has
  // buttons of its own, a "Download options" among them) is still what is on screen.
  await expect(page.getByRole('tab', { name: 'Original' })).toBeVisible({ timeout: 10_000 });
}

/** Create a batch and return its ID */
export async function createBatch(
  page: Page,
  name: string,
): Promise<string> {
  await page.goto('/batches');
  await waitReady(page);
  const createBtn = page
    .getByRole('button', { name: /Create Batch/i })
    .first();
  await createBtn.click();
  const nameInput = page.getByLabel(/Batch Name/i);
  await expect(nameInput).toBeVisible({ timeout: 3_000 });
  await nameInput.fill(name);
  await page.getByRole('button', { name: /^Create$/i }).click();
  await page.waitForURL(/\/batches\/[a-f0-9-]+/, { timeout: 10_000 });
  return page.url().match(/\/batches\/([a-f0-9-]+)/)?.[1] ?? '';
}

/** On a batch's page, add the first `count` library images through the picker and wait for the toast. */
export async function addImagesToBatch(page: Page, count: number = 3): Promise<void> {
  await page.getByRole('button', { name: 'Add Images' }).click();
  const dialog = page.getByRole('dialog');
  const pickerCards = dialog.locator('.MuiCard-root');
  await expect(pickerCards.first()).toBeVisible({ timeout: 15_000 });
  expect(await pickerCards.count(), `the picker offers at least ${count} images`).toBeGreaterThanOrEqual(count);
  for (let i = 0; i < count; i++) {
    await pickerCards.nth(i).click();
  }
  await dialog.getByRole('button', { name: /Add to Batch/i }).click();
  await expect(dialog).toBeHidden({ timeout: 10_000 });
  await expect(page.getByText(`Added ${count} image${count !== 1 ? 's' : ''} to batch`)).toBeVisible({
    timeout: 10_000,
  });
}

/**
 * On a batch's page: output WebP at `width` px wide, Process All, and wait until that job (by its id) completes.
 * The job must be accepted (201). A 640-wide WebP of test-photo.jpg is 640x480, a size none of the
 * thumbnails (96, 200 and 400 px wide) has, so later checks can tell the job's output apart.
 */
export async function processBatchAsWebP(page: Page, width: number, imageCount: number): Promise<void> {
  const section = page.getByRole('button', { name: /^Output Format & Size/ });
  if ((await section.getAttribute('aria-expanded')) !== 'true') await section.click();
  await expect(section).toHaveAttribute('aria-expanded', 'true');
  await page.getByRole('combobox', { name: /^Output Format/ }).click();
  await page.getByRole('option', { name: 'WebP', exact: true }).click();
  await page.getByLabel('Width', { exact: true }).fill(String(width));

  const submitted = page.waitForResponse(
    (res) => res.request().method() === 'POST' && /\/api\/v1\/jobs\/$/.test(res.url()),
  );
  await page.getByRole('button', { name: `Process All (${imageCount} image${imageCount === 1 ? '' : 's'})` }).click();
  const response = await submitted;
  expect(response.status(), 'the job is accepted').toBe(201);
  await waitForJobCompleted(page, ((await response.json()) as { id: string }).id);
}

/**
 * On a batch's page, right after Process All was accepted: wait until the page's polling reports that job (by its
 * id, not an earlier one) completed, then for the run list's "Completed". The page polls every 3 s and a job takes
 * longer than its POST's answer, so calling this once the POST has answered misses nothing.
 */
export async function waitForJobCompleted(page: Page, jobId: string): Promise<void> {
  await page.waitForResponse(
    async (res) => {
      if (res.request().method() !== 'GET' || !res.url().includes(`/api/v1/jobs/${jobId}/`)) return false;
      const job = (await res.json().catch(() => null)) as { status?: string } | null;
      return job?.status === 'completed';
    },
    { timeout: 150_000 },
  );
  await expect(page.getByText('Completed', { exact: true }).first()).toBeVisible();
}

/** Navigate via sidebar link */
export async function navigateViaSidebar(
  page: Page,
  linkText: string,
): Promise<void> {
  // The first match is the Library row: the folders and batches listed after it may hold the same word
  const sidebarLink = page
    .locator('.MuiListItemButton-root')
    .filter({ hasText: linkText })
    .first();
  await expect(sidebarLink).toBeVisible({ timeout: 5_000 });
  await sidebarLink.click();
  await waitReady(page);
}
