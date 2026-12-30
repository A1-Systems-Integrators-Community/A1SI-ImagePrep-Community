// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for importing on /images: "Import images…", "Import folder…" and a drop on the window, through the shell's
 * own bridge code (helpers/shell.ts) to the engine's path routes.
 *
 * Accepted: JPEG, PNG and WebP one at a time and together, then a portrait, a 2000x1500 JPEG and a square PNG one
 * after another on one page; each says how many came in and raises the library's count by exactly that. A picture the
 * folder holds already is skipped and said so. Refused: a corrupt JPEG, an empty PNG and a .txt are named with the
 * reason and add nothing, alone or beside a good one. A folder import counts what it left out. A drop takes files and
 * a folder at once.
 *
 * Serial: each test starts from the count the previous one left. No route stubs.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { test, expect, type Page } from './helpers/fixtures';
import {
  closeResult,
  expectLibraryCount,
  goToImages,
  importedText,
  importFiles,
  pickImages,
  trackConsoleErrors,
} from './helpers/page-helpers';
import { choose, dragFiles } from './helpers/shell';
import { FIXTURES } from './helpers/test-image';
import { resetUserData } from './helpers/data';

test.beforeAll(async () => {
  await resetUserData();
});

const NOT_AN_IMAGE = 'The file isn’t a readable image.';
const NOT_SUPPORTED = 'This kind of file isn’t supported.';

/** The refused files of the result dialog, each with its reason. */
const refused = (page: Page) =>
  page.getByRole('list', { name: 'Items that could not be imported' }).getByRole('listitem');

async function importAccepted(page: Page, files: string[], countAfter: number): Promise<void> {
  await importFiles(page, files);
  await expectLibraryCount(page, countAfter);
}

test.describe.serial('Import', () => {
  test('IM1: a JPEG is imported and shows its thumbnail', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await expectLibraryCount(page, 0);
    await importAccepted(page, [FIXTURES.jpeg], 1);
    await expect(page.getByRole('img', { name: 'test-photo.jpg' })).toBeVisible();
    assertNoErrors();
  });

  test('IM2: a PNG is imported', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await importAccepted(page, [FIXTURES.png], 2);
    await expect(page.getByRole('img', { name: 'test-image.png' })).toBeVisible();
    assertNoErrors();
  });

  test('IM3: a WebP is imported', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await importAccepted(page, [FIXTURES.webp], 3);
    await expect(page.getByRole('img', { name: 'test-photo.webp' })).toBeVisible();
    assertNoErrors();
  });

  test('IM4: pictures the folder holds already are skipped, and said so', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await pickImages(page, [FIXTURES.jpeg, FIXTURES.png, FIXTURES.webp]);
    await expect(page.getByText('Nothing new to import.')).toBeVisible({ timeout: 30_000 });
    await expect(
      page.getByText('3 images were skipped as identical to a picture in this folder.'),
    ).toBeVisible();
    await closeResult(page);
    await expectLibraryCount(page, 3);
    assertNoErrors();
  });

  test('IM5: a portrait JPEG, a 2000x1500 JPEG and a square PNG, one after another on one page', async ({ page }) => {
    test.setTimeout(90_000);
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await importAccepted(page, [FIXTURES.portrait], 4);
    await importAccepted(page, [FIXTURES.large], 5);
    await importAccepted(page, [FIXTURES.square], 6);
    for (const name of ['test-portrait.jpg', 'test-large.jpg', 'test-square.png']) {
      await expect(page.getByRole('img', { name })).toBeVisible();
    }
    assertNoErrors();
  });

  test('IM6: a corrupt JPEG, an empty PNG and a text file are refused, each with its reason', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    // A PNG signature with nothing readable after it: past the first bytes, refused when it is read
    const truncated = test.info().outputPath('test-truncated.png');
    fs.writeFileSync(truncated, Buffer.from('\x89PNG\r\n\x1a\nnot a png', 'latin1'));
    await goToImages(page);
    await expectLibraryCount(page, 6);
    await pickImages(page, [FIXTURES.corrupt, FIXTURES.empty, FIXTURES.invalid, truncated]);
    await expect(page.getByText('No images were imported.')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('4 items could not be imported')).toBeVisible();
    await expect(refused(page)).toHaveCount(4);
    for (const [name, reason] of [
      ['test-corrupt.jpg', NOT_SUPPORTED],
      ['test-empty.png', NOT_SUPPORTED],
      [path.basename(FIXTURES.invalid), NOT_SUPPORTED],
      ['test-truncated.png', NOT_AN_IMAGE],
    ]) {
      await expect(refused(page).filter({ hasText: name })).toContainText(reason);
    }
    await closeResult(page);
    await page.reload();
    await expectLibraryCount(page, 6);
    assertNoErrors();
  });

  test('IM7: a good picture beside a bad one comes in', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await pickImages(page, [FIXTURES.corrupt, FIXTURES.landscape]);
    await expect(page.getByText(importedText(1))).toBeVisible({ timeout: 30_000 });
    await expect(refused(page)).toHaveCount(1);
    await closeResult(page);
    await expectLibraryCount(page, 7);
    assertNoErrors();
  });

  test('IM8: a folder is imported whole, and what it left out is counted', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    const folder = test.info().outputPath('holiday');
    fs.mkdirSync(path.join(folder, 'day one'), { recursive: true });
    // Bytes after the last chunk make it another picture
    const png = fs.readFileSync(FIXTURES.png);
    fs.writeFileSync(path.join(folder, 'a.png'), Buffer.concat([png, Buffer.from('a')]));
    fs.writeFileSync(path.join(folder, 'day one', 'b.png'), Buffer.concat([png, Buffer.from('b')]));
    fs.writeFileSync(path.join(folder, 'notes.txt'), 'not a picture');
    await goToImages(page);
    choose(page, { folder });
    await page.getByRole('button', { name: 'Import folder…' }).click();
    await expect(page.getByText(importedText(2))).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText('1 file of another kind')).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
    await expectLibraryCount(page, 9);
    assertNoErrors();
  });

  test('IM9: files and a folder dropped on the window are imported', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    const folder = test.info().outputPath('dropped');
    fs.mkdirSync(folder);
    const png = fs.readFileSync(FIXTURES.png);
    const single = test.info().outputPath('single.png');
    fs.writeFileSync(single, Buffer.concat([png, Buffer.from('single')]));
    fs.writeFileSync(path.join(folder, 'c.png'), Buffer.concat([png, Buffer.from('c')]));
    await goToImages(page);
    const drag = await dragFiles(page, [single, folder]);
    await expect(page.getByText('Drop to add to your library')).toBeVisible();
    await drag.drop();
    await expect(page.getByText('Drop to add to your library')).toBeHidden();
    await expect(page.getByText(importedText(2))).toBeVisible({ timeout: 30_000 });
    await closeResult(page);
    await expectLibraryCount(page, 11);
    assertNoErrors();
  });

  test('IM10: a closed file dialog changes nothing', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await pickImages(page, []);
    await expect(page.getByRole('button', { name: 'Import images…' })).toBeEnabled();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expectLibraryCount(page, 11);
    assertNoErrors();
  });
});
