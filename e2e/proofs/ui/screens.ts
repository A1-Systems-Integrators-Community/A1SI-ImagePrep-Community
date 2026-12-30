// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * What the UI proofs' flows share (flows.ui.ts, zz-pages.ui.ts): library files, the steps through the
 * screens, and `look`, which saves a screenshot and checks the layout.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, type Page } from '../../helpers/fixtures';
import { closeResult, createBatch, goToImages, importedText, pickImages, waitReady } from '../../helpers/page-helpers';
import { LIBRARY_DIR } from '../lib/env';

/** Library files by name, from sources/ or derived/. A missing one fails the flow. */
export function files(...names: string[]): string[] {
  return names.map((name) => {
    const found = ['sources', 'derived'].map((d) => path.join(LIBRARY_DIR, d, name)).find((p) => fs.existsSync(p));
    if (!found) throw new Error(`${name} is not in the library: run make proofs-library`);
    return found;
  });
}
export const series = (stem: string, from: number, to: number, ext: string) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${stem}-${String(from + i).padStart(2, '0')}.${ext}`);

/** A screenshot, and the layout checks on what is on screen. */
export async function look(page: Page, name: string): Promise<void> {
  await waitReady(page);
  const dir = path.join(process.env.E2E_RUN_DIR!, 'screens');
  fs.mkdirSync(dir, { recursive: true });
  // Pictures in the window have a moment to arrive.
  await page
    .waitForFunction(
      () => [...document.images].every((i) => i.complete || i.getBoundingClientRect().top > innerHeight),
      undefined,
      { timeout: 15_000 },
    )
    .catch(() => expect.soft(false, `${name}: pictures still loading after 15 s`).toBe(true));
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
  const problems = await page.evaluate(() => {
    const out: string[] = [];
    // A toast or closed drawer sits outside on purpose; what counts is page content cut off at the right.
    const root = document.querySelector('main') ?? document.body;
    const past = [...root.querySelectorAll('*')].filter((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.right <= innerWidth + 1) return false;
      for (let p = el.parentElement; p && p !== root; p = p.parentElement) {
        if (/(auto|scroll|hidden)/.test(getComputedStyle(p).overflowX)) return false;
      }
      return true;
    });
    if (past.length) {
      const widest = Math.max(...past.map((el) => el.getBoundingClientRect().right));
      out.push(`content runs ${Math.round(widest - innerWidth)} px past the window`);
    }
    const broken = [...document.images].filter((i) => i.complete && i.naturalWidth === 0 && i.getAttribute('src'));
    if (broken.length) out.push(`${broken.length} broken pictures: ${broken.slice(0, 3).map((i) => i.alt).join(', ')}`);
    return out;
  });
  for (const problem of problems) expect.soft(problem, `${name}: ${problem}`).toBe('');
}

export async function importFiles(page: Page, paths: string[]): Promise<void> {
  await goToImages(page);
  await pickImages(page, paths);
  await expect(page.getByText(importedText(paths.length))).toBeVisible({ timeout: 8 * 60_000 });
  await closeResult(page);
}

/** A new batch holding exactly these library files, picked in the dialog. */
export async function batchOf(page: Page, name: string, paths: string[]): Promise<void> {
  await createBatch(page, name);
  await page.getByRole('button', { name: 'Add Images' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('.MuiCard-root').first()).toBeVisible();
  // The picker shows 50 at a time: Load More until each file is there.
  const more = dialog.getByRole('button', { name: 'Load More' });
  for (const file of paths.map((p) => path.basename(p))) {
    const card = dialog.getByRole('img', { name: file, exact: true });
    while ((await card.count()) === 0) {
      const loaded = await dialog.locator('.MuiCard-root').count();
      await more.click();
      await expect.poll(() => dialog.locator('.MuiCard-root').count(), 'Load More adds pictures').toBeGreaterThan(loaded);
    }
    await card.click();
  }
  await expect(dialog.getByText(`${paths.length} image${paths.length === 1 ? '' : 's'} selected`)).toBeVisible();
  await dialog.getByRole('button', { name: 'Add to Batch' }).click();
  await expect(dialog).toBeHidden();
}

/** Wheel every scrolling box down half a screen, and back to the top from the end (the grid draws only what shows). */
export async function scrollGrids(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const el of [document.scrollingElement!, ...document.querySelectorAll('main, main *')]) {
      const scrolls = el === document.scrollingElement || /(auto|scroll)/.test(getComputedStyle(el).overflowY);
      if (!scrolls || el.scrollHeight <= el.clientHeight + 1) continue;
      const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
      el.scrollTop = atEnd ? 0 : el.scrollTop + el.clientHeight / 2;
    }
  });
}

/** The Images page's count goes past one page of 50 once the grid is scrolled to its end. */
export async function expectAllOnScroll(page: Page, subtitle: RegExp): Promise<void> {
  await goToImages(page);
  await expect
    .poll(async () => {
      await scrollGrids(page);
      return Number(subtitle.exec(await page.locator('main').innerText())?.[1] ?? 0);
    }, { message: 'scrolling loads the pictures past the first 50', timeout: 90_000, intervals: [400] })
    .toBeGreaterThan(50);
}

export async function goToBatchFromList(page: Page, name: string): Promise<void> {
  await page.goto('/batches');
  // The page's list, not the sidebar's shortcut to the same batch
  await page.getByRole('main').getByText(name, { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Add Images' })).toBeVisible();
}

export async function section(page: Page, name: string): Promise<void> {
  const header = page.getByRole('button', { name: new RegExp(`^${name}`) });
  if ((await header.getAttribute('aria-expanded')) !== 'true') await header.click();
}

export async function choose(page: Page, box: RegExp, option: string | RegExp): Promise<void> {
  await page.getByRole('combobox', { name: box }).click();
  await page.getByRole('option', { name: option, exact: typeof option === 'string' }).click();
}

/** A choice in the Filters panel (under the toolbar's Filters button), which is closed again after it. */
export async function filter(page: Page, change: () => Promise<void>): Promise<void> {
  await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await change();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Filters' })).toBeHidden();
}

/** Process All, and wait for that job to end, as `expected`. */
export async function processAll(page: Page, count: number, minutes = 5, expected = 'completed'): Promise<void> {
  const submitted = page.waitForResponse((r) => r.request().method() === 'POST' && /\/api\/v1\/jobs\/$/.test(r.url()));
  const button = page.getByRole('button', { name: /^Process All/ });
  // The button names the whole batch, however many pictures the page has loaded.
  await expect(button).toHaveText(`Process All (${count} image${count === 1 ? '' : 's'})`);
  await button.click();
  const response = await submitted;
  expect(response.status(), 'the job is accepted').toBe(201);
  const { id } = (await response.json()) as { id: string };
  let status = '';
  let total = 0;
  await page.waitForResponse(
    async (r) => {
      if (r.request().method() !== 'GET' || !r.url().includes(`/api/v1/jobs/${id}/`)) return false;
      const job = (await r.json().catch(() => null)) as { status?: string; total_images?: number } | null;
      status = job?.status ?? '';
      total = job?.total_images ?? 0;
      return ['completed', 'partial', 'failed', 'cancelled'].includes(status);
    },
    { timeout: minutes * 60_000 },
  );
  expect(status).toBe(expected);
  expect(total, 'the job takes the whole batch').toBe(count);
  const label = `${expected[0]!.toUpperCase()}${expected.slice(1)}`;
  await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
}

export async function openFromLibrary(page: Page, file: string): Promise<void> {
  await goToImages(page);
  await page.getByRole('img', { name: file, exact: true }).first().dblclick();
  // The address changes before the view's code has loaded and drawn.
  await expect(page.getByRole('button', { name: 'Go back' })).toBeVisible();
  await expect(page.getByRole('img', { name: file, exact: true }).first()).toBeVisible();
}
