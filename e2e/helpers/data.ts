// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Test data over the public REST API, in the local account's one organization (helpers/api.ts signs in).
 *
 * Specs that import images, create batches or make folders leave rows behind that the next spec doesn't expect, so
 * each starts with `resetUserData()`.
 */

import * as path from 'node:path';
import { authFetch } from './api';
import { MAIN_HEADER, mainToken } from './launch';

let org: string | null = null;

/** The account was reset (auth.spec): its organization is another one now. */
export function forgetOrganization(): void {
  org = null;
}

/** The id of the account's organization, as `/user/me/` names it. */
export async function testOrgId(): Promise<string> {
  if (org) return org;
  const res = await authFetch('/api/v1/user/me/');
  if (!res.ok) throw new Error(`Resolve org failed: GET /user/me/ ${res.status} ${await res.text()}`);
  const { memberships } = (await res.json()) as { memberships?: { organization: { id: number | string } }[] };
  const found = memberships?.[0];
  if (!found) throw new Error('Resolve org failed: the account has no organization');
  org = String(found.organization.id);
  return org;
}

/** A signed-in request in the account's organization. */
async function orgFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('X-Organization-Id', await testOrgId());
  return authFetch(path, { ...init, headers });
}

function json(method: string, body: unknown): RequestInit {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

interface ListResponse<T> {
  count?: number;
  next?: string | null;
  results?: T[];
}

export async function listIds(path: string): Promise<string[]> {
  const ids: string[] = [];
  // Cursor-paginated lists (50 a page) carry `next`; unpaginated ones (folders, tags) are plain arrays.
  let url: string | null = path;
  while (url) {
    const res: Response = await orgFetch(url);
    if (!res.ok) {
      throw new Error(`List ${path} failed: ${res.status} ${await res.text()}`);
    }
    const body = (await res.json()) as ListResponse<{ id: string }> | { id: string }[];
    const page: { id: string }[] = Array.isArray(body) ? body : (body.results ?? []);
    for (const item of page) ids.push(item.id);
    // `next` names the host the Vite proxy used: keep its path and query only.
    const next = !Array.isArray(body) && body.next ? new URL(body.next) : null;
    url = next ? `${next.pathname}${next.search}` : null;
  }
  return ids;
}

export async function deleteEach(path: string, ids: string[]): Promise<void> {
  for (const id of ids) {
    const res = await orgFetch(`${path}${id}/`, { method: 'DELETE' });
    // 204 = deleted, 404 = already gone (cascade). Anything else would leave data for the next spec.
    if (res.status !== 204 && res.status !== 404) {
      throw new Error(`Reset failed: DELETE ${path}${id}/ ${res.status} ${await res.text()}`);
    }
  }
}

/**
 * Wipe all batches, images, folders and tags. Order matters: batches first (so BatchImage rows go), then images,
 * folders and tags. Deleting an image is a soft delete: the rows stay, hidden from every list, until the retention
 * purge erases them 30 days later; the API can't delete them sooner.
 */
export async function resetUserData(): Promise<void> {
  const [batchIds, imageIds, folderIds, tagIds] = await Promise.all([
    listIds('/api/v1/batches/'),
    listIds('/api/v1/images/'),
    listIds('/api/v1/folders/'),
    listIds('/api/v1/tags/'),
  ]);
  await deleteEach('/api/v1/batches/', batchIds);
  await deleteEach('/api/v1/images/', imageIds);
  await deleteEach('/api/v1/folders/', folderIds);
  await deleteEach('/api/v1/tags/', tagIds);
}

async function create(path: string, what: string, init: RequestInit): Promise<string> {
  const res = await orgFetch(path, init);
  if (res.status !== 201) {
    throw new Error(`${what} failed: POST ${path} ${res.status} ${await res.text()}`);
  }
  return String(((await res.json()) as { id: number | string }).id);
}

/** Create a tag over REST, for specs that need one to exist already. */
export async function createTag(name: string, color = '#6B7280'): Promise<string> {
  return create('/api/v1/tags/', 'Create tag', json('POST', { name, color }));
}

/** Create an empty batch over REST; returns its id. */
export async function createBatchViaApi(name: string): Promise<string> {
  return create('/api/v1/batches/', 'Create batch', json('POST', { name }));
}

/** Create a folder at the root over REST; returns its id. */
export async function createFolderViaApi(name: string): Promise<string> {
  return create('/api/v1/folders/', 'Create folder', json('POST', { name }));
}

/** Import a fixture image at the root over REST, by path as the shell does; returns the image's id. */
export async function importImageViaApi(filePath: string): Promise<string> {
  const request = json('POST', { paths: [filePath] });
  const headers = new Headers(request.headers);
  headers.set(MAIN_HEADER, mainToken());
  const res = await orgFetch('/api/v1/images/import/', { ...request, headers });
  const body = (await res.json().catch(() => null)) as { results?: { status: string; id?: string }[] } | null;
  const made = body?.results?.[0];
  if (res.status !== 200 || made?.status !== 'ok' || !made.id) {
    throw new Error(`Import of ${path.basename(filePath)} failed: ${res.status} ${JSON.stringify(body)}`);
  }
  return made.id;
}

/**
 * Add images to a batch over REST, when a spec needs exactly those images there (the picker shows them all). The API
 * answers 200 with `added: 0` for an id outside the organization or soft-deleted, so the count is checked too.
 */
export async function addImagesToBatchViaApi(batchId: string, imageIds: string[]): Promise<void> {
  const path = `/api/v1/batches/${batchId}/images/`;
  const res = await orgFetch(path, json('POST', { image_ids: imageIds }));
  if (res.status !== 200) {
    throw new Error(`Add images failed: POST ${path} ${res.status} ${await res.text()}`);
  }
  const { added } = (await res.json()) as { added: number };
  if (added !== imageIds.length) {
    throw new Error(`Add images failed: POST ${path} added ${added} of ${imageIds.length}`);
  }
}

export interface ApiImage {
  id: string;
  filename: string;
  ai_detection_score: number | null;
}

/** The images (one page of up to 100), as the API lists them. */
export async function listImagesViaApi(): Promise<ApiImage[]> {
  const res = await orgFetch('/api/v1/images/?page_size=100');
  if (!res.ok) throw new Error(`List images failed: GET /images/ ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { results?: ApiImage[] } | ApiImage[];
  return Array.isArray(body) ? body : (body.results ?? []);
}

/** Set an image's tags over REST (replaces them). */
export async function setImageTags(imageId: string, tagIds: string[]): Promise<void> {
  const res = await orgFetch(`/api/v1/images/${imageId}/`, json('PATCH', { tag_ids: tagIds.map(Number) }));
  if (!res.ok) throw new Error(`Tag image failed: PATCH /images/${imageId}/ ${res.status} ${await res.text()}`);
}

/** Score an image now (the API's synchronous score view) and return its AI-detection score. */
export async function scoreImageViaApi(imageId: string): Promise<number> {
  const res = await orgFetch(`/api/v1/images/${imageId}/score/`, { method: 'POST' });
  if (res.status !== 200) throw new Error(`Score failed: POST /images/${imageId}/score/ ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { ai_detection_score?: number; score?: number };
  const score = body.ai_detection_score ?? body.score;
  if (typeof score !== 'number') throw new Error(`Score failed: no score in ${JSON.stringify(body)}`);
  return score;
}

/**
 * Cancel a processing job, the cleanup for a job a failed test would leave running. A 400 means it had already
 * finished between the caller's last look and now, which needs no cleanup either.
 */
export async function cancelJobViaApi(jobId: string): Promise<void> {
  const res = await orgFetch(`/api/v1/jobs/${jobId}/cancel/`, { method: 'POST' });
  if (res.status !== 200 && res.status !== 400) {
    throw new Error(`Cancel failed: POST /jobs/${jobId}/cancel/ ${res.status} ${await res.text()}`);
  }
}

/** GET a path in the account's organization; the status and the parsed body (null when not JSON). */
export async function apiGet(path: string): Promise<{ status: number; body: unknown }> {
  const res = await orgFetch(path);
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
}
