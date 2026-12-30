// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The batch list's filters and count, and a soft-deleted picture leaving its batches (accepted.json A-30, A-31).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dashed, hex, insertImage, makeJobsApp, otherOrg, type TestApi } from './helpers.js';

type Json = Record<string, unknown>;

let api: TestApi;
beforeEach(async () => {
  api = await makeJobsApp();
});
afterEach(async () => {
  await api.close();
});

/** A batch made `days` ago, holding these images. */
async function batch(
  name: string,
  images: string[] = [],
  { description = '', days = 0, org = 1 } = {},
): Promise<string> {
  const id = hex();
  const at = new Date(Date.UTC(2026, 5, 30 - days, 12))
    .toISOString()
    .replace('T', ' ')
    .replace('Z', '000');
  await api.db
    .insertInto('batches_batch')
    .values({
      id,
      name,
      description,
      image_count: images.length,
      created_at: at,
      updated_at: at,
      created_by_id: 1,
      organization_id: org,
    })
    .execute();
  for (const [order, image] of images.entries())
    await api.db
      .insertInto('batches_batchimage')
      .values({ batch_id: id, image_id: image, order, added_at: at })
      .execute();
  return dashed(id);
}

async function picture(type: string, score: number | null, tag?: number): Promise<string> {
  const id = await insertImage(api, { filename: `${hex()}.png` });
  await api.db
    .updateTable('images_image')
    .set({ content_type: type, ai_detection_score: score })
    .where('id', '=', id)
    .execute();
  if (tag !== undefined)
    await api.db.insertInto('images_image_tags').values({ image_id: id, tag_id: tag }).execute();
  return id;
}

const softDelete = (id: string) =>
  api.db.updateTable('images_image').set({ is_deleted: 1 }).where('id', '=', id).execute();

async function names(query: string): Promise<string[]> {
  const r = await api.json<{ results: Json[]; count?: number }>({
    method: 'GET',
    url: `/api/v1/batches/?include_count=true&${query}`,
  });
  expect(r.status).toBe(200);
  expect(r.body.count).toBe(r.body.results.length);
  return r.body.results.map((b) => String(b.name)).sort();
}

describe('GET /batches/ filters (A-31)', () => {
  it('searches names and descriptions, taking % and _ literally', async () => {
    await batch('Spring campaign');
    await batch('Winter', [], { description: 'for the spring catalogue' });
    await batch('100% done');
    await batch('1000 done');
    expect(await names('search=spring')).toEqual(['Spring campaign', 'Winter']);
    expect(await names(`search=${encodeURIComponent('100%')}`)).toEqual(['100% done']);
    expect(await names('search=nothing')).toEqual([]);
  });

  it('keeps batches made between the dates', async () => {
    await batch('today');
    await batch('last week', [], { days: 7 });
    expect(await names('created_after=2026-06-29T00:00:00Z')).toEqual(['today']);
    expect(await names('created_before=2026-06-29T00:00:00Z')).toEqual(['last week']);
    expect(await names('created_after=nonsense')).toEqual(['last week', 'today']);
  });

  it('keeps batches that hold one live picture matching every picture filter', async () => {
    const tag = await api.db
      .insertInto('images_tag')
      .values({ name: 'keep', color: '#000000', organization_id: 1 })
      .returning('id')
      .executeTakeFirstOrThrow();
    const jpeg = await picture('image/jpeg', 0.9, tag.id);
    const png = await picture('image/png', 0.1);
    const gone = await picture('image/webp', 0.5);
    await batch('mixed', [jpeg, png]);
    await batch('png only', [png]);
    await batch('deleted', [gone]);
    await softDelete(gone);

    expect(await names('content_type=image/jpeg')).toEqual(['mixed']);
    expect(await names('content_type=image/png')).toEqual(['mixed', 'png only']);
    expect(await names('ai_score_min=0.5')).toEqual(['mixed']);
    expect(await names('ai_score_max=0.5')).toEqual(['mixed', 'png only']);
    expect(await names(`tags=${tag.id}`)).toEqual(['mixed']);
    // One picture must match all of them: the JPEG is the high score, the PNG is not.
    expect(await names('content_type=image/png&ai_score_min=0.5')).toEqual([]);
    expect(await names('content_type=image/webp')).toEqual([]);
  });

  it('counts the whole filtered list, on every page of it', async () => {
    for (let i = 0; i < 52; i++) await batch(`run ${i}`, [], { days: i % 20 });
    await batch('other');
    type Page = { results: Json[]; count: number; next: string | null };
    const first = await api.json<Page>({
      method: 'GET',
      url: '/api/v1/batches/?include_count=true&search=run',
    });
    expect([first.body.results.length, first.body.count]).toEqual([50, 52]);
    const next = new URL(first.body.next!);
    const second = await api.json<Page>({ method: 'GET', url: `${next.pathname}${next.search}` });
    expect(second.body.count).toBe(52);
  });

  it("never lists or counts another organization's batches, whatever the filter", async () => {
    const org = await otherOrg(api.db);
    const theirs = await insertImage(api, { org });
    await api.db
      .updateTable('images_image')
      .set({ ai_detection_score: 0.9 })
      .where('id', '=', theirs)
      .execute();
    await batch('spring theirs', [theirs], { org });
    for (const query of ['', 'search=spring', 'content_type=image/png', 'ai_score_min=0.5'])
      expect(await names(query)).toEqual([]);
  });

  it('says how long the list is only when asked', async () => {
    await batch('one');
    const r = await api.json<Json>({ method: 'GET', url: '/api/v1/batches/' });
    expect(r.body).not.toHaveProperty('count');
  });
});

describe('a soft-deleted picture and its batches (A-30)', () => {
  it('is not listed or counted, on the list, the detail or the images page', async () => {
    const kept = await picture('image/png', null);
    const gone = await picture('image/png', null);
    const id = await batch('two', [kept, gone]);
    await softDelete(gone);

    const list = await api.json<{ results: Json[] }>({ method: 'GET', url: '/api/v1/batches/' });
    expect(list.body.results[0]!.image_count).toBe(1);
    const detail = await api.json<{ image_count: number; images: Json[] }>({
      method: 'GET',
      url: `/api/v1/batches/${id}/`,
    });
    expect(detail.body.image_count).toBe(1);
    expect(detail.body.images).toHaveLength(1);
    const images = await api.json<{ results: { image: Json }[] }>({
      method: 'GET',
      url: `/api/v1/batches/${id}/images/`,
    });
    expect(images.body.results.map((m) => m.image.id)).toEqual([dashed(kept)]);
  });

  it('leaves a batch with nothing to download when it was all of it', async () => {
    const gone = await picture('image/png', null);
    const id = await batch('one', [gone]);
    await softDelete(gone);
    for (const url of [
      `/api/v1/batches/${id}/download/`,
      `/api/v1/batches/${id}/download/instagram/`,
    ]) {
      const r = await api.json<Json>({ method: 'GET', url });
      expect([r.status, r.body.detail]).toEqual([400, 'Batch contains no images.']);
    }
  });

  it('is not copied into a duplicate', async () => {
    const kept = await picture('image/png', null);
    const gone = await picture('image/png', null);
    const id = await batch('two', [kept, gone]);
    await softDelete(gone);
    const copy = await api.json<Json>({
      method: 'POST',
      url: `/api/v1/batches/${id}/duplicate/`,
      payload: {},
    });
    expect(copy.status).toBe(201);
    expect(copy.body.image_count).toBe(1);
  });
});
