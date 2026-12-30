// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for downloads, with one JPEG processed by a real job to a 640x480 WebP:
 * - on the image's page: Download Original (the file as imported) and Download All Variants (ZIP);
 * - on a batch card in /batches: Download Batch (ZIP) and Download for Platform (a per-platform ZIP).
 * Each download is saved and checked: the original byte for byte; each ZIP by its signature, its name and an entry
 * only that file can hold (the job's output, which neither the thumbnails nor the originals are named like).
 * Then a CJK-named image (写真.jpg, test-large.jpg's bytes, also 640x480 once processed) in a CJK-named batch: its
 * batch ZIP, its original and its variants ZIP download under their own names, which the API sends as filename*
 * beside an ASCII stand-in.
 *
 * Serial: the tests share the batch. No route stubs.
 */
import * as fs from 'node:fs';
import { test, expect, type Page } from './helpers/fixtures';
import { savedBy, type Saved } from './helpers/shell';
import {
  addImagesToBatch,
  createBatch,
  goToImages,
  openFirstImage,
  processBatchAsWebP,
  trackConsoleErrors,
  importFiles,
  waitReady,
} from './helpers/page-helpers';
import { FIXTURES } from './helpers/test-image';
import { addImagesToBatchViaApi, createBatchViaApi, listImagesViaApi, resetUserData } from './helpers/data';

test.beforeAll(async () => {
  await resetUserData();
});

/** Click a download menu item and return the saved file. */
async function download(page: Page, item: string): Promise<Saved> {
  return savedBy(page, () => page.getByRole('menuitem', { name: item }).click());
}

/** The entry names in a ZIP's central directory (one `PK\\x01\\x02` header per entry). */
function zipEntries(bytes: Buffer): string[] {
  const names: string[] = [];
  for (let at = bytes.indexOf('PK\x01\x02', 0, 'latin1'); at !== -1; at = bytes.indexOf('PK\x01\x02', at + 4, 'latin1')) {
    const nameLength = bytes.readUInt16LE(at + 28);
    names.push(bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8'));
  }
  return names.sort();
}

/** A ZIP named `name` holding exactly `entries`. */
async function expectZip(dl: Saved, name: RegExp, entries: string[]): Promise<void> {
  expect(dl.name).toMatch(name);
  const { bytes } = dl;
  expect(bytes.subarray(0, 2).toString('latin1'), 'a ZIP starts with "PK"').toBe('PK');
  expect(zipEntries(bytes)).toEqual([...entries].sort());
}

// An output is named "<image>_<label>_<width>x<height>.<format>" (library-api download-names.ts); a job with inline
// options is labelled "Custom (inline)" (jobs-api), and the 800x600 JPEG comes out 640x480. The
// size tells two inline runs apart, and a second identical run would be "... (2).webp". The thumbnails are
// not variants, so they are in no ZIP.
const JOB_OUTPUT = 'test-photo_Custom (inline)_640x480.webp';

test.describe.serial('Downloads', () => {
  const BATCH_NAME = `E2E-Download-${Date.now()}`;

  function batchMenu(page: Page, name = BATCH_NAME) {
    return page
      .locator('.MuiCard-root')
      .filter({ has: page.getByText(name, { exact: true }) })
      .getByRole('button', { name: 'Download options' });
  }

  test('DL1: A JPEG in a batch, processed', async ({ page }) => {
    test.setTimeout(180_000);
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await importFiles(page, [FIXTURES.jpeg]);
    await createBatch(page, BATCH_NAME);
    await addImagesToBatch(page, 1);
    await processBatchAsWebP(page, 640, 1);
    assertNoErrors();
  });

  test('DL2: Download Original returns the imported file byte for byte', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await openFirstImage(page);

    await page.getByRole('button', { name: 'Download options' }).click();
    await expect(page.getByRole('menuitem')).toHaveText(['Download Original', 'Download All Variants (ZIP)']);
    const dl = await download(page, 'Download Original');
    expect(dl.name).toBe('test-photo.jpg');
    expect(dl.bytes.equals(fs.readFileSync(FIXTURES.jpeg))).toBe(true);
    assertNoErrors();
  });

  test('DL3: Download All Variants returns a ZIP holding only the job output', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);
    await goToImages(page);
    await openFirstImage(page);

    await page.getByRole('button', { name: 'Download options' }).click();
    await expectZip(await download(page, 'Download All Variants (ZIP)'), /^test-photo_variants\.zip$/, [JOB_OUTPUT]);
    assertNoErrors();
  });

  test('DL4: A batch card offers the batch ZIP and per-platform ZIPs', async ({ page }) => {
    test.setTimeout(90_000);
    const assertNoErrors = trackConsoleErrors(page);
    await page.goto('/batches');
    await waitReady(page);

    await batchMenu(page).click();
    await expect(page.getByRole('menuitem')).toHaveText(['Download Batch (ZIP)', 'Download for Platform']);
    // The batch ZIP holds the original and the job's output, no thumbnail
    await expectZip(await download(page, 'Download Batch (ZIP)'), /\.zip$/, [
      'originals/test-photo.jpg',
      `processed/test-photo.jpg/${JOB_OUTPUT}`,
    ]);

    await batchMenu(page).click();
    await page.getByRole('menuitem', { name: 'Download for Platform' }).click();
    for (const platform of ['LinkedIn', 'Twitter / X', 'Facebook', 'Instagram', 'YouTube']) {
      await expect(page.getByRole('menuitem', { name: platform, exact: true })).toBeVisible();
    }
    // The server names the bundle after the batch (Content-Disposition)
    // No output has a LinkedIn size, so the bundle falls back to the original
    await expectZip(
      await download(page, 'LinkedIn'),
      new RegExp(`^${BATCH_NAME}_linkedin\\.zip$`),
      ['linkedin/test-photo.jpg'],
    );
    assertNoErrors();
  });

  // A name outside printable ASCII: the API sends `filename="<ASCII stand-in>"; filename*=utf-8''<name>`, which the
  // shell reads for the name its save dialog suggests (`desktop/src/bridge/download.ts`).
  // test-large.jpg's bytes (2000x1500, so 640x480 once processed): test-photo.jpg's would be a duplicate, which the
  // API names "写真 (Duplicate).jpg"
  const CJK_NAME = '写真.jpg';
  const CJK_SOURCE = FIXTURES.large;
  const CJK_BATCH = `${BATCH_NAME}-写真`;
  const CJK_OUTPUT = '写真_Custom (inline)_640x480.webp';
  let cjkImageId: string;

  test('DL5: A CJK-named JPEG in a CJK-named batch of its own, processed', async ({ page }) => {
    test.setTimeout(180_000);
    const assertNoErrors = trackConsoleErrors(page);
    // In the test's output folder, which Playwright removes whatever the outcome
    const cjkFile = test.info().outputPath(CJK_NAME);
    fs.copyFileSync(CJK_SOURCE, cjkFile);
    await goToImages(page);
    await importFiles(page, [cjkFile]);

    // Its own batch, over REST: the picker would offer test-photo.jpg too
    const image = (await listImagesViaApi()).find((i) => i.filename === CJK_NAME);
    expect(image, `${CJK_NAME} is in the library`).toBeDefined();
    cjkImageId = image!.id;
    const batchId = await createBatchViaApi(CJK_BATCH);
    await addImagesToBatchViaApi(batchId, [cjkImageId]);

    await page.goto(`/batches/${batchId}`);
    await waitReady(page);
    await processBatchAsWebP(page, 640, 1);
    assertNoErrors();
  });

  test('DL6: The CJK-named batch ZIP, original and variants ZIP download under their own names', async ({ page }) => {
    const assertNoErrors = trackConsoleErrors(page);

    // The batch ZIP: filename*, not the ASCII stand-in
    await page.goto('/batches');
    await waitReady(page);
    await batchMenu(page, CJK_BATCH).click();
    await expectZip(await download(page, 'Download Batch (ZIP)'), new RegExp(`^${CJK_BATCH}\\.zip$`), [
      `originals/${CJK_NAME}`,
      `processed/${CJK_NAME}/${CJK_OUTPUT}`,
    ]);

    await page.goto(`/images/${cjkImageId}`);
    await waitReady(page);
    await expect(page.getByText(CJK_NAME).first()).toBeVisible();

    // The original
    await page.getByRole('button', { name: 'Download options' }).click();
    const original = await download(page, 'Download Original');
    expect(original.name).toBe(CJK_NAME);
    expect(original.bytes.equals(fs.readFileSync(CJK_SOURCE))).toBe(true);

    // The variants ZIP: filename* again
    await page.getByRole('button', { name: 'Download options' }).click();
    await expectZip(await download(page, 'Download All Variants (ZIP)'), /^写真_variants\.zip$/, [CJK_OUTPUT]);
    assertNoErrors();
  });
});
