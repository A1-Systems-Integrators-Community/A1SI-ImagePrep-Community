// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The app driven by its screens with real files: import, batches, options, processing and downloads
 * (zz-pages.ui.ts looks at the pages afterward). Every step saves a screenshot to
 * <run>/screens/. Layout problems (content past the window, pictures that do not load) are soft failures, so a flow goes
 * on and reports them all. Nothing is deleted here: the library stays for `make proofs-browse`. The flows share one
 * account and library; each uses files of its own.
 */
import * as path from 'node:path';
import { test, expect } from '../../helpers/fixtures';
import { savedBy } from '../../helpers/shell';
import { batchOf, choose, expectAllOnScroll, files, goToBatchFromList, importFiles, look, openFromLibrary, processAll, scrollGrids, section, series } from './screens';

test('U1 every common format imports and shows', async ({ page }) => {
  const set = files(
    'lossless-federal-01.png',
    'phone-iphone-01.jpg',
    'fmt-avif-q80-flora-01.avif',
    'fmt-tiff-deflate-landscape-01.tif',
    'webp-01.webp',
  );
  await importFiles(page, set);
  // A TIFF has no picture until its thumbnail is made; the grid must pick that up without a reload.
  const tiff = path.basename(set[3]!);
  const thumbnail = page.locator(`img[alt="${tiff}"][srcset]`);
  await expect.poll(() => thumbnail.evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 60_000 }).toBeGreaterThan(0);
  await look(page, 'u1-library');
  await openFromLibrary(page, path.basename(set[1]!));
  await look(page, 'u1-image');
  await openFromLibrary(page, tiff);
  await expect(page.getByTestId('preview-note')).toContainText('A preview of the TIFF file');
  await look(page, 'u1-tiff-view');
});

test('U2 small batch, simple options, download', async ({ page }) => {
  const set = files(...series('wildlife', 1, 5, 'jpg'), 'urban-03.jpg');
  await importFiles(page, set);
  await batchOf(page, 'UI small simple', set);
  await section(page, 'Output Format & Size');
  await choose(page, /^Output Format/, 'WebP');
  await page.getByLabel('Width', { exact: true }).fill('1600');
  await look(page, 'u2-options');
  await processAll(page, set.length);
  await look(page, 'u2-done');
  await page.getByRole('button', { name: 'Job actions' }).first().click();
  const zip = await savedBy(page, () => page.getByRole('menuitem', { name: 'Download Outputs (ZIP)' }).click());
  expect(zip.name).toMatch(/\.zip$/);
  await openFromLibrary(page, 'wildlife-01.jpg');
  await look(page, 'u2-result');
});

test('U3 large batch of 60', async ({ page }) => {
  const set = files(...series('lossless-federal', 2, 24, 'png'), ...series('phone-iphone', 2, 4, 'jpg'), ...series('phone-pixel', 1, 3, 'jpg'),
    ...series('phone-samsung', 1, 3, 'jpg'), ...series('nasa', 1, 2, 'jpg'),
    ...series('portrait', 1, 5, 'jpg'), ...series('landscape', 1, 8, 'jpg'), ...series('flora', 1, 4, 'jpg'),
    ...series('sky', 1, 3, 'jpg'), ...series('transport', 1, 4, 'jpg'), ...series('astro', 1, 2, 'jpg'));
  await importFiles(page, set);
  await look(page, 'u3-library');
  // The whole library's count, before any scrolling: this flow's 60 and those before it.
  await expect.poll(async () => Number(/(\d+) images in your library/.exec(await page.locator('main').innerText())?.[1] ?? 0)).toBeGreaterThan(60);
  // The library pages 50 at a time: scrolling to the end of the grid must bring the rest.
  await expectAllOnScroll(page, /(\d+) images in your library/);
  await batchOf(page, 'UI large simple', set);
  await look(page, 'u3-batch');
  // The batch page too: all 60, by scrolling.
  await goToBatchFromList(page, 'UI large simple');
  const seen = new Set<string>();
  await expect
    .poll(async () => {
      const names = await page.locator('main img[alt]').evaluateAll((imgs) => imgs.map((i) => i.getAttribute('alt') ?? ''));
      for (const name of names) seen.add(name);
      await scrollGrids(page);
      return seen.size;
    }, { message: 'every picture of the batch can be scrolled to', timeout: 90_000, intervals: [400] })
    .toBe(set.length);
  await section(page, 'Output Format & Size');
  await choose(page, /^Output Format/, 'JPEG');
  await page.getByLabel('Width', { exact: true }).fill('1024');
  await processAll(page, set.length, 12);
  await look(page, 'u3-done');
});

test('U4 complex options: crop, contrast, watermark', async ({ page }) => {
  const set = files('urban-01.jpg', 'urban-02.jpg', 'urban-04.jpg');
  await importFiles(page, set);
  await batchOf(page, 'UI complex', set);
  await section(page, 'Output Format & Size');
  await choose(page, /^Output Format/, 'JPEG');
  await page.getByLabel('Width', { exact: true }).fill('1200');
  await choose(page, /^Crop Mode/, 'Aspect Ratio');
  await page.getByRole('textbox', { name: /^Crop Ratio/ }).fill('4:5');
  await section(page, 'Exposure & Tone');
  await page.getByText('Auto Contrast', { exact: true }).click();
  await section(page, 'Watermark & Canvas');
  await page.getByLabel('Watermark Text').fill('UI proof');
  await look(page, 'u4-options');
  await processAll(page, set.length);
  await openFromLibrary(page, 'urban-01.jpg');
  await look(page, 'u4-result');
});

test('U5 platform preset', async ({ page }) => {
  const set = files('statue-01.jpg', 'statue-02.jpg');
  await importFiles(page, set);
  await batchOf(page, 'UI platform preset', set);
  await choose(page, /Load Preset/, /YouTube Thumbnail/);
  await section(page, 'Output Format & Size');
  await expect(page.getByLabel('Width', { exact: true })).toHaveValue('1280');
  await look(page, 'u5-preset');
  await processAll(page, set.length);
});
