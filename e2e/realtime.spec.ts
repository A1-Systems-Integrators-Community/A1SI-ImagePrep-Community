// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * E2E tests for real-time + reliability concerns (RT1-RT5):
 *   - RT1: Job progress polling, against stubbed job routes — the UI advances across polls
 *   - RT2: No job WebSocket is opened: job state comes from polling
 *   - RT3: Session — protected API calls carry it and succeed, with no lock screen
 *   - RT5: A failed image list (500, stubbed) — the page says why, and Retry loads it
 *
 * Tests run serially: RT5 needs the image RT1 imported.
 *
 * IMPORTANT context for future maintainers:
 *   - The app has no WebSocket code: job state comes from
 *     polling only. The session's end is auth.spec.ts.
 */
import { test, expect, type Route } from './helpers/fixtures';
import { FIXTURES } from './helpers/test-image';
import {
  addImagesToBatch,
  createBatch,
  expectLibraryCount,
  goToImages,
  trackConsoleErrors,
  importFiles,
  waitReady,
} from './helpers/page-helpers';
import { resetUserData } from './helpers/data';

test.beforeAll(async () => {
  await resetUserData();
});

test.describe.serial('Real-time and reliability', () => {
  const STAMP = Date.now();

  // -------------------------------------------------------------------------
  // RT1: Job progress polling, against stubbed job routes
  //
  // A real job on two small images finishes inside one 3 s poll interval, so the intermediate states can't be
  // observed on the worker (processing-lifecycle PL4 runs a real job to Completed). The stub advances one image
  // per poll of GET /jobs/<id>/, so the card must show 1/3, then 2/3, then Completed: this checks the frontend's
  // polling loop (useJobPolling), not the worker.
  // -------------------------------------------------------------------------
  test('RT1: Job progress polling — the card steps through 1/3 and 2/3 to Completed', async ({ page }) => {
    test.setTimeout(60_000);
    const assertNoErrors = trackConsoleErrors(page);

    // Job state machine — each GET /jobs/ poll advances `completed_images`
    // by one until the final state. The first POST captures the batch
    // id we created so the JobList filter matches.
    const fakeJobId = '00000000-0000-4000-8000-0000000000a1';
    const TOTAL = 3;
    let completed = 0;
    let realBatchId: string | null = null;
    let status: 'pending' | 'running' | 'completed' = 'pending';

    const buildJob = () => ({
      id: fakeJobId,
      name: `RT1-Polling-${STAMP}`,
      status,
      total_images: TOTAL,
      completed_images: completed,
      failed_images: 0,
      preset_name: null,
      options_snapshot: {},
      created_at: '2026-05-23T00:00:00Z',
      updated_at: '2026-05-23T00:00:00Z',
      batch: realBatchId, // JobList filters by `batch` (not batch_id)
    });

    // Helper that advances the job state one tick. Called from BOTH
    // the list GET (initial fetchJobs from JobList) AND the per-job GET
    // (useJobPolling tick).
    const advanceStatus = () => {
      if (status === 'pending') {
        status = 'running';
      } else if (status === 'running' && completed < TOTAL) {
        completed += 1;
        if (completed === TOTAL) status = 'completed';
      }
    };

    // Per-job GET /api/v1/jobs/<id>/ — useJobPolling hits this every
    // 3s. Register BEFORE the catch-all so it wins the more-specific
    // match (Playwright applies routes last-registered-first).
    await page.route(`**/api/v1/jobs/${fakeJobId}/`, async (route) => {
      const req = route.request();
      if (req.method() === 'GET') {
        advanceStatus();
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(buildJob()),
        });
      }
      return route.fallback();
    });

    // The job list, with or without a query string (JobList filters by batch)
    await page.route(/\/api\/v1\/jobs\/(\?.*)?$/, async (route) => {
      const req = route.request();
      if (req.method() === 'POST') {
        const body = (req.postDataJSON() as { batch_id?: string }) ?? {};
        realBatchId = body.batch_id ?? null;
        completed = 0;
        status = 'pending';
        return route.fulfill({
          status: 201,
          contentType: 'application/json',
          body: JSON.stringify(buildJob()),
        });
      }
      if (req.method() === 'GET') {
        // Don't advance on the list call — only the per-job poll
        // should drive progress. Returning the current snapshot is
        // enough for JobList's initial fetchJobs.
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            count: 1,
            next: null,
            previous: null,
            results: [buildJob()],
          }),
        });
      }
      return route.fallback();
    });

    // /batches/<id>/runs/ — return empty so JobList doesn't merge in
    // unrelated historical runs that would obscure our synthetic job.
    await page.route(/\/api\/v1\/batches\/[a-f0-9-]+\/runs\//, async (route) => {
      if (route.request().method() === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([]),
        });
      }
      return route.fallback();
    });

    // Real import + batch creation so the Process All button is enabled
    // against a legitimate batch detail page (the POST /jobs/ stub
    // intercepts before any real worker call).
    await goToImages(page);
    await importFiles(page, [FIXTURES.png]);
    await createBatch(page, `RT1-Batch-${STAMP}`);
    await addImagesToBatch(page, 1);
    await page.getByRole('button', { name: 'Process All (1 image)' }).click();

    // Observe progress: each useJobPolling tick triggers GET /jobs/<id>/
    // and our stub advances completed → 1, 2, 3. JobCard renders the
    // percent inside the CircularProgress caption as
    //   <Typography variant="caption">{percent}%</Typography>
    // We also observe completed_images count via the "N/M images" text
    // (more reliable than the % caption which only shows in determinate
    // mode — pending+0% is indeterminate and renders NO caption).
    // Each poll of GET /jobs/<id>/ advances the stub by one image, so the card must step through every
    // state in turn (one poll round every 3 s) and end on Completed
    for (const step of ['1/3 images', '2/3 images']) {
      await expect(page.getByText(step, { exact: true }).first()).toBeVisible({ timeout: 15_000 });
    }
    await expect(page.locator('.MuiChip-root').filter({ hasText: /^Completed$/ })).toBeVisible({ timeout: 15_000 });

    assertNoErrors();
  });

  // -------------------------------------------------------------------------
  // RT2: no job WebSocket
  //
  // Job state comes from polling alone (RT1). The dev server's own Vite HMR socket, on the
  // root path, is the only WebSocket expected.
  // -------------------------------------------------------------------------
  test('RT2: No job WebSocket is opened', async ({ page }) => {
    test.setTimeout(30_000);
    const assertNoErrors = trackConsoleErrors(page);

    const sockets: string[] = [];
    page.on('websocket', (ws) => sockets.push(ws.url()));

    // The Images page mounts the job list and its polling; a job socket would open here
    await goToImages(page);
    await waitReady(page);

    expect(sockets.filter((url) => new URL(url).pathname !== '/')).toEqual([]);

    assertNoErrors();
  });

  // -------------------------------------------------------------------------
  // RT3: The session over page loads
  //
  // The session token lives in sessionStorage: the first page signs in silently (no password), later pages reuse it.
  // Protected calls carry it and none is answered 401.
  // -------------------------------------------------------------------------
  test('RT3: Protected API calls carry the session and succeed', async ({ page }) => {
    test.setTimeout(20_000);
    const assertNoErrors = trackConsoleErrors(page);

    const protectedRequests: Array<{ url: string; hasAuth: boolean; status: number | null }> = [];

    page.on('request', (req) => {
      const url = req.url();
      if (url.includes('/api/v1/')) {
        const auth = req.headers()['authorization'] ?? '';
        protectedRequests.push({
          url,
          hasAuth: auth.startsWith('Bearer '),
          status: null,
        });
      }
    });

    page.on('response', (res) => {
      const url = res.url();
      const entry = protectedRequests.find((r) => r.url === url && r.status === null);
      if (entry) entry.status = res.status();
    });

    await page.goto('/');
    await waitReady(page);

    // Trigger a few API calls by navigating across pages.
    await page.goto('/images');
    await waitReady(page);
    await page.goto('/batches');
    await waitReady(page);

    // The app, not a lock screen.
    await expect(page.getByRole('heading', { name: 'Batches', level: 1 })).toBeVisible();
    expect(page.url()).toContain('/batches');

    // At least one API call fired with a bearer token.
    const authedRequests = protectedRequests.filter((r) => r.hasAuth);
    expect(
      authedRequests.length,
      `Expected at least one /api/v1/ request with Authorization: Bearer header. All requests: ${JSON.stringify(protectedRequests.map((r) => ({ ...r, url: r.url.split('?')[0] })))}`,
    ).toBeGreaterThan(0);

    // No 401 reached the page (it would mean the session ended under it).
    const unauthorized = protectedRequests.filter((r) => r.status === 401);
    expect(
      unauthorized,
      `Expected zero 401 responses; saw: ${JSON.stringify(unauthorized)}`,
    ).toHaveLength(0);

    assertNoErrors();
  });

  // -------------------------------------------------------------------------
  // RT5: A failed image list (500, stubbed)
  //
  // The Images page says the list could not be loaded, with the API's `detail`, instead of passing for an empty
  // library, and its Retry asks again. RT1 left one image in the library.
  // -------------------------------------------------------------------------
  test('RT5: A failed image list says why, and Retry loads it', async ({ page }) => {
    test.setTimeout(30_000);
    const assertNoErrors = trackConsoleErrors(page);
    const FAILED = 'Internal server error (test stub).';

    // Stub the list (GET /images/, with or without a query) with a 500; imports pass through.
    const fail = (route: Route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ detail: FAILED }),
          })
        : route.fallback();
    await page.route('**/api/v1/images/?**', fail);
    await page.route('**/api/v1/images/', fail);

    await page.goto('/images');
    await waitReady(page);
    await expect(page.getByRole('heading', { name: /Images/i }).first()).toBeVisible({ timeout: 10_000 });

    const alert = page.getByRole('alert').filter({ hasText: 'Your images could not be loaded' });
    await expect(alert).toContainText(FAILED, { timeout: 10_000 });
    await expect(page.getByText('No images yet')).toBeHidden();
    // The list's loading spinner has ended: the store clears isLoading on the error.
    await expect(page.locator('main .MuiCircularProgress-root')).toHaveCount(0);

    await page.unroute('**/api/v1/images/?**');
    await page.unroute('**/api/v1/images/');
    const listed = page.waitForResponse(
      (res) => res.request().method() === 'GET' && /\/api\/v1\/images\/(\?|$)/.test(res.url()),
    );
    await alert.getByRole('button', { name: 'Retry' }).click();
    expect((await listed).status()).toBe(200);
    await expect(alert).toBeHidden();
    await expectLibraryCount(page, 1);

    assertNoErrors();
  });
});
