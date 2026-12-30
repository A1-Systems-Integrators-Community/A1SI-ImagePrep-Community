// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The batch routes (the parts that
// do not need the task bodies), and their error bodies.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { batchSeams } from '../src/routes/batches.js';
import { jsonText, parseUuid } from '../src/batches-values.js';
import {
  dashed,
  dbTime,
  hex,
  insertImage,
  makeJobsApp,
  otherOrg,
  type TestApi,
} from './helpers.js';

type Json = Record<string, unknown>;

let api: TestApi;
beforeEach(async () => {
  api = await makeJobsApp();
});
afterEach(async () => {
  batchSeams.afterLoad = null;
  await api.close();
});

async function makeBatch(name = 'Test Batch', description?: string): Promise<string> {
  const r = await api.json<Json>({
    method: 'POST',
    url: '/api/v1/batches/',
    payload: description === undefined ? { name } : { name, description },
  });
  expect(r.status).toBe(201);
  return String(r.body.id);
}

const sourceImages = async (n = 3, org = 1): Promise<string[]> => {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push(await insertImage(api, { org, filename: `batch_${i}.png` }));
  return ids;
};

/** A membership row written directly. */
async function member(batch: string, image: string, order: number): Promise<void> {
  await api.db
    .insertInto('batches_batchimage')
    .values({ batch_id: batch.replaceAll('-', ''), image_id: image, order, added_at: dbTime() })
    .execute();
}

async function syncCount(batch: string): Promise<void> {
  const id = batch.replaceAll('-', '');
  const { n } = await api.db
    .selectFrom('batches_batchimage')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .where('batch_id', '=', id)
    .executeTakeFirstOrThrow();
  await api.db
    .updateTable('batches_batch')
    .set({ image_count: Number(n) })
    .where('id', '=', id)
    .execute();
}

async function batchRow(batch: string) {
  return api.db
    .selectFrom('batches_batch')
    .selectAll()
    .where('id', '=', batch.replaceAll('-', ''))
    .executeTakeFirst();
}

async function orders(batch: string): Promise<Record<string, number>> {
  const rows = await api.db
    .selectFrom('batches_batchimage')
    .select(['image_id', 'order'])
    .where('batch_id', '=', batch.replaceAll('-', ''))
    .execute();
  return Object.fromEntries(rows.map((r) => [r.image_id, r.order]));
}

const images = (batch: string, method: 'POST' | 'DELETE', ids: unknown) =>
  api.json<Json>({
    method,
    url: `/api/v1/batches/${batch}/images/`,
    payload: { image_ids: ids },
  });

async function insertJob(
  batch: string,
  fields: { status: string; completedAt?: string | null; createdAt?: string },
): Promise<string> {
  const id = hex();
  await api.db
    .insertInto('processing_processingjob')
    .values({
      id,
      name: '',
      options_snapshot: '{}',
      status: fields.status,
      total_images: 1,
      completed_images: 1,
      failed_images: 0,
      error_summary: '[]',
      started_at: null,
      completed_at: fields.completedAt ?? null,
      created_at: fields.createdAt ?? dbTime(),
      batch_id: batch.replaceAll('-', ''),
      created_by_id: 1,
      organization_id: 1,
      preset_id: null,
    })
    .execute();
  return id;
}

async function insertOutput(source: string, job: string): Promise<void> {
  await api.db
    .insertInto('images_outputimage')
    .values({
      id: hex(),
      kind: 'variant',
      file: `1/outputs/${source}/${hex()}.jpg`,
      preset_label: '',
      format: 'jpeg',
      width: 800,
      height: 600,
      file_size: 5000,
      quality: null,
      ai_detection_score: null,
      ai_detection_engine: '',
      ai_score_details: '[]',
      quality_metrics: '{}',
      exif_data: '{}',
      created_at: dbTime(),
      job_id: job,
      source_id: source,
    })
    .execute();
}

// ---- list, create, retrieve, update, delete, images, duplicate ------------------------------------------------------

describe('the batch list', () => {
  it('list returns org scoped batches', async () => {
    const batch = await makeBatch();
    const other = await otherOrg(api.db);
    await api.db
      .insertInto('batches_batch')
      .values({
        id: hex(),
        name: 'Theirs',
        description: '',
        image_count: 0,
        created_at: dbTime(),
        updated_at: dbTime(),
        created_by_id: null,
        organization_id: other,
      })
      .execute();
    const r = await api.json<{ results: Json[]; next: null; previous: null }>({
      method: 'GET',
      url: '/api/v1/batches/',
    });
    expect(r.status).toBe(200);
    expect(r.body.results.map((b) => b.id)).toEqual([batch]);
    expect(r.body).toMatchObject({ next: null, previous: null });
  });

  it('list unauthenticated returns 401', async () => {
    const r = await api.json({ method: 'GET', url: '/api/v1/batches/', session: false });
    expect(r.status).toBe(401);
  });

  it('pages at 50, newest first', async () => {
    for (let i = 0; i < 51; i++) {
      await api.db
        .insertInto('batches_batch')
        .values({
          id: hex(),
          name: `b${i}`,
          description: '',
          image_count: 0,
          created_at: dbTime(),
          updated_at: dbTime(),
          created_by_id: 1,
          organization_id: 1,
        })
        .execute();
    }
    const first = await api.json<{ results: Json[]; next: string }>({
      method: 'GET',
      url: '/api/v1/batches/',
    });
    expect(first.body.results).toHaveLength(50);
    expect(first.body.results[0]!.name).toBe('b50');
    const next = new URL(first.body.next);
    const second = await api.json<{ results: Json[]; previous: string | null }>({
      method: 'GET',
      url: `${next.pathname}${next.search}`,
    });
    expect(second.body.results.map((b) => b.name)).toEqual(['b0']);
    expect(second.body.previous).not.toBeNull();
  });
});

describe('creating a batch', () => {
  it('create batch', async () => {
    const r = await api.json<Json>({
      method: 'POST',
      url: '/api/v1/batches/',
      payload: { name: 'New Batch', description: 'Test description' },
    });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ name: 'New Batch', image_count: 0 });
    // the batch's fields, as the downloads trace shows them
    expect(Object.keys(r.body)).toEqual([
      'id',
      'organization',
      'created_by',
      'created_by_username',
      'name',
      'description',
      'image_count',
      'created_at',
      'updated_at',
    ]);
    expect(r.body).toMatchObject({
      organization: 1,
      created_by: 1,
      description: 'Test description',
    });
    expect(String(r.body.created_by_username)).toMatch(/^local-/);
  });

  it('create without name returns 400', async () => {
    const r = await api.json({
      method: 'POST',
      url: '/api/v1/batches/',
      payload: { description: 'No name' },
    });
    expect(r).toEqual({ status: 400, body: { name: ['This field is required.'] } });
  });

  it('refuses a blank, a too-long and a null name, and strips the name', async () => {
    const post = (payload: unknown) =>
      api.json<Json>({ method: 'POST', url: '/api/v1/batches/', payload: payload as Json });
    expect((await post({ name: '   ' })).body).toEqual({ name: ['This field may not be blank.'] });
    expect((await post({ name: 'x'.repeat(256) })).body).toEqual({
      name: ['Ensure this field has no more than 255 characters.'],
    });
    expect((await post({ name: null })).body).toEqual({ name: ['This field may not be null.'] });
    const ok = await post({ name: '  Trim  ', description: '  d ' });
    expect(ok.body).toMatchObject({ name: 'Trim', description: 'd' });
    expect((await post([1])).body).toEqual({
      non_field_errors: ['Invalid data. Expected a dictionary, but got list.'],
    });
  });
});

describe('retrieving, updating and deleting a batch', () => {
  it('retrieve returns detail with images', async () => {
    const batch = await makeBatch();
    const r = await api.json<Json>({ method: 'GET', url: `/api/v1/batches/${batch}/` });
    expect(r.status).toBe(200);
    expect(r.body.name).toBe('Test Batch');
    expect(r.body.images).toEqual([]);
  });

  it('the detail previews the first 20 images in their order', async () => {
    const batch = await makeBatch();
    const ids = await sourceImages(21);
    for (const [n, id] of ids.entries()) await member(batch, id, 20 - n);
    const r = await api.json<{ images: Json[] }>({
      method: 'GET',
      url: `/api/v1/batches/${batch}/`,
    });
    expect(r.body.images).toHaveLength(20);
    expect(r.body.images[0]).toMatchObject({ order: 0, image: { id: dashed(ids[20]!) } });
    expect(Object.keys(r.body.images[0]!)).toEqual(['id', 'image', 'order', 'added_at']);
  });

  it('an unknown, a foreign or an unreadable id is a 404', async () => {
    const other = await otherOrg(api.db);
    const theirs = hex();
    await api.db
      .insertInto('batches_batch')
      .values({
        id: theirs,
        name: 'Theirs',
        description: '',
        image_count: 0,
        created_at: dbTime(),
        updated_at: dbTime(),
        created_by_id: null,
        organization_id: other,
      })
      .execute();
    for (const id of ['00000000-0000-4000-8000-000000000000', dashed(theirs), 'nope']) {
      const r = await api.json({ method: 'GET', url: `/api/v1/batches/${id}/` });
      expect(r).toEqual({ status: 404, body: { detail: 'No Batch matches the given query.' } });
    }
  });

  it('a batch is found by any spelling of its UUID', async () => {
    const batch = await makeBatch();
    const bare = batch.replaceAll('-', '').toUpperCase();
    const r = await api.json<Json>({ method: 'GET', url: `/api/v1/batches/${bare}/` });
    expect(r.status).toBe(200);
    expect(r.body.id).toBe(batch);
  });

  it('update batch name', async () => {
    const batch = await makeBatch();
    const r = await api.json<Json>({
      method: 'PATCH',
      url: `/api/v1/batches/${batch}/`,
      payload: { name: 'Renamed Batch' },
    });
    expect(r.status).toBe(200);
    expect((await batchRow(batch))!.name).toBe('Renamed Batch');
    expect(r.body.name).toBe('Renamed Batch');
  });

  it('PATCH keeps a description it does not send; there is no PUT', async () => {
    const batch = await makeBatch('A', 'keep');
    const url = `/api/v1/batches/${batch}/`;
    const r = await api.json<Json>({ method: 'PATCH', url, payload: { name: 'B' } });
    expect(r.body).toMatchObject({ name: 'B', description: 'keep' });
    expect((await api.json({ method: 'PUT', url, payload: { name: 'C' } })).status).toBe(405);
  });

  it('destroy deletes batch', async () => {
    const batch = await makeBatch();
    const [image] = await sourceImages(1);
    await member(batch, image!, 0);
    const job = await insertJob(batch, { status: 'completed' });
    const r = await api.call({ method: 'DELETE', url: `/api/v1/batches/${batch}/` });
    expect(r.statusCode).toBe(204);
    expect(await batchRow(batch)).toBeUndefined();
    // the memberships go with it, the job keeps its row and loses the batch
    expect(await orders(batch)).toEqual({});
    const left = await api.db
      .selectFrom('processing_processingjob')
      .select('batch_id')
      .where('id', '=', job)
      .executeTakeFirstOrThrow();
    expect(left.batch_id).toBeNull();
  });
});

describe('the batch images', () => {
  it('get images returns empty list', async () => {
    const batch = await makeBatch();
    const r = await api.json<Json>({ method: 'GET', url: `/api/v1/batches/${batch}/images/` });
    expect(r).toEqual({ status: 200, body: { next: null, previous: null, results: [] } });
  });

  it('the list is newest first, paged at 50 on added_at', async () => {
    const batch = await makeBatch();
    const ids = await sourceImages(51);
    for (const [n, id] of ids.entries()) await member(batch, id, n);
    const first = await api.json<{ results: Json[]; next: string }>({
      method: 'GET',
      url: `/api/v1/batches/${batch}/images/`,
    });
    expect(first.body.results).toHaveLength(50);
    expect(first.body.results[0]).toMatchObject({ order: 50, image: { id: dashed(ids[50]!) } });
    const next = new URL(first.body.next);
    const second = await api.json<{ results: Json[] }>({
      method: 'GET',
      url: `${next.pathname}${next.search}`,
    });
    expect(second.body.results.map((r) => r.order)).toEqual([0]);
  });

  it('post adds images to batch', async () => {
    const batch = await makeBatch();
    const ids = await sourceImages();
    const r = await images(batch, 'POST', ids.map(dashed));
    expect(r).toEqual({ status: 200, body: { added: 3, image_count: 3 } });
  });

  it('post skips duplicate images', async () => {
    const batch = await makeBatch();
    const [img] = await sourceImages(1);
    await member(batch, img!, 0);
    await syncCount(batch);
    const r = await images(batch, 'POST', [dashed(img!)]);
    expect(r).toEqual({ status: 200, body: { added: 0, image_count: 1 } });
  });

  it('delete removes images from batch', async () => {
    const batch = await makeBatch();
    const ids = await sourceImages();
    for (const [i, id] of ids.entries()) await member(batch, id, i);
    await syncCount(batch);
    const r = await images(batch, 'DELETE', [dashed(ids[0]!)]);
    expect(r).toEqual({ status: 200, body: { removed: 1, image_count: 2 } });
  });

  it('image_count updates on add', async () => {
    const batch = await makeBatch();
    const ids = await sourceImages();
    await images(batch, 'POST', ids.slice(0, 2).map(dashed));
    expect((await batchRow(batch))!.image_count).toBe(2);
  });

  it('image_count updates on remove', async () => {
    const batch = await makeBatch();
    const ids = await sourceImages();
    for (const [i, id] of ids.entries()) await member(batch, id, i);
    await syncCount(batch);
    await images(batch, 'DELETE', [dashed(ids[0]!), dashed(ids[1]!)]);
    expect((await batchRow(batch))!.image_count).toBe(1);
  });

  it('an add after a removal takes a new order', async () => {
    const batch = await makeBatch();
    const [a, b, c, d] = await sourceImages(4);
    for (const image of [a, b, c]) {
      expect(await images(batch, 'POST', [dashed(image!)])).toMatchObject({
        status: 200,
        body: { added: 1 },
      });
    }
    await images(batch, 'DELETE', [dashed(a!)]);
    expect(await images(batch, 'POST', [dashed(d!)])).toMatchObject({ body: { added: 1 } });
    expect(await orders(batch)).toEqual({ [b!]: 1, [c!]: 2, [d!]: 3 });
  });

  for (const method of ['POST', 'DELETE'] as const) {
    it(`a batch deleted meanwhile is 404 [${method.toLowerCase()}]`, async () => {
      const batch = await makeBatch();
      const [image] = await sourceImages(1);
      batchSeams.afterLoad = async () => {
        await api.db
          .deleteFrom('batches_batch')
          .where('id', '=', batch.replaceAll('-', ''))
          .execute();
      };
      const r = await images(batch, method, [dashed(image!)]);
      expect(r).toEqual({ status: 404, body: { detail: 'Batch not found.' } });
    });
  }

  it('an add and a removal run in their own transaction', async () => {
    const batch = await makeBatch();
    const [image] = await sourceImages(1);
    const added = await images(batch, 'POST', [dashed(image!)]);
    const removed = await images(batch, 'DELETE', [dashed(image!)]);
    expect([added.status, added.body.added]).toEqual([200, 1]);
    expect([removed.status, removed.body.removed]).toEqual([200, 1]);
    expect((await batchRow(batch))!.image_count).toBe(0);
  });

  it('an add and a removal: overlapping writes take turns', async () => {
    // Every write runs inside one write transaction, which is the lock: concurrent adds get distinct orders and the count
    // each writes is the one after the other's commit.
    const batch = await makeBatch();
    const ids = await sourceImages(4);
    const results = await Promise.all(ids.map((id) => images(batch, 'POST', [dashed(id)])));
    expect(results.every((r) => r.status === 200 && r.body.added === 1)).toBe(true);
    expect(Object.values(await orders(batch)).sort()).toEqual([0, 1, 2, 3]);
    expect(results.map((r) => r.body.image_count).sort()).toEqual([1, 2, 3, 4]);
    const both = await Promise.all([
      images(batch, 'DELETE', [dashed(ids[0]!)]),
      images(batch, 'DELETE', [dashed(ids[1]!)]),
    ]);
    expect(both.map((r) => r.body.image_count).sort()).toEqual([2, 3]);
    expect((await batchRow(batch))!.image_count).toBe(2);
  });

  it('an unknown image is not added; deleted and foreign images are not added either', async () => {
    const batch = await makeBatch();
    const other = await otherOrg(api.db);
    const [theirs] = await sourceImages(1, other);
    const gone = await insertImage(api, { isDeleted: true });
    const r = await images(batch, 'POST', [
      '00000000-0000-4000-8000-000000000000',
      dashed(theirs!),
      dashed(gone),
    ]);
    expect(r).toEqual({ status: 200, body: { added: 0, image_count: 0 } });
  });

  it('the image_ids refusals are field-error bodies', async () => {
    const batch = await makeBatch();
    const url = `/api/v1/batches/${batch}/images/`;
    const post = (payload: unknown) =>
      api.json<Json>({ method: 'POST', url, payload: payload as Json });
    expect((await post({})).body).toEqual({ image_ids: ['This field is required.'] });
    expect((await post({ image_ids: [] })).body).toEqual({
      image_ids: ['Ensure this field has at least 1 elements.'],
    });
    expect((await post({ image_ids: 'abc' })).body).toEqual({
      image_ids: ['Expected a list of items but got type "str".'],
    });
    expect((await post({ image_ids: { a: 1 } })).body).toEqual({
      image_ids: ['Expected a list of items but got type "dict".'],
    });
    expect((await post({ image_ids: null })).body).toEqual({
      image_ids: ['This field may not be null.'],
    });
    const bad = await post({ image_ids: ['nope', '00000000-0000-4000-8000-000000000000', null] });
    expect(bad).toEqual({
      status: 400,
      body: { image_ids: { '0': ['Must be a valid UUID.'], '2': ['This field may not be null.'] } },
    });
    const nullBody = await api.json<Json>({
      method: 'POST',
      url,
      payload: 'null',
      headers: { 'content-type': 'application/json' },
    });
    expect(nullBody.body).toEqual({ non_field_errors: ['This field may not be null.'] });
    const del = await api.json<Json>({ method: 'DELETE', url, payload: { image_ids: [] } });
    expect(del.body).toEqual({ image_ids: ['Ensure this field has at least 1 elements.'] });
  });
});

describe('duplicate', () => {
  it('duplicate copies name description and images', async () => {
    const batch = await makeBatch('Test Batch', 'Original description');
    const ids = await sourceImages();
    for (const [i, id] of ids.entries()) await member(batch, id, i);
    await syncCount(batch);
    const r = await api.json<Json>({ method: 'POST', url: `/api/v1/batches/${batch}/duplicate/` });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ name: 'Test Batch (copy)', image_count: 3 });
    const copy = String(r.body.id);
    expect((await batchRow(copy))!.description).toBe('Original description');
    expect(Object.keys(await orders(copy))).toHaveLength(3);
  });

  it('duplicate numbers the copy afresh', async () => {
    const batch = await makeBatch();
    const [first, second, third] = await sourceImages();
    await member(batch, first!, 0);
    await member(batch, second!, 0);
    await member(batch, third!, 5);
    const r = await api.json<Json>({ method: 'POST', url: `/api/v1/batches/${batch}/duplicate/` });
    expect(r.status).toBe(201);
    expect(await orders(String(r.body.id))).toEqual({ [first!]: 0, [second!]: 1, [third!]: 2 });
  });

  it('duplicate with custom name', async () => {
    const batch = await makeBatch();
    const r = await api.json<Json>({
      method: 'POST',
      url: `/api/v1/batches/${batch}/duplicate/`,
      payload: { name: 'My Custom Copy' },
    });
    expect(r.status).toBe(201);
    expect(r.body.name).toBe('My Custom Copy');
  });

  it('a name that is not a string is stored as its text', async () => {
    const batch = await makeBatch();
    const dup = (payload: unknown) =>
      api.json<Json>({
        method: 'POST',
        url: `/api/v1/batches/${batch}/duplicate/`,
        payload: payload as Json,
      });
    expect((await dup({ name: 12 })).body.name).toBe('12');
    expect((await dup({ name: true })).body.name).toBe('True');
    expect((await dup({ name: ['a', "it's"] })).body.name).toBe("['a', \"it's\"]");
    expect((await dup({ name: '  spaced  ' })).body.name).toBe('  spaced  ');
  });

  it('A-J10: a null name or a body that is not an object is a 400', async () => {
    const batch = await makeBatch();
    const dup = (payload: unknown) =>
      api.json<Record<string, unknown>>({
        method: 'POST',
        url: `/api/v1/batches/${batch}/duplicate/`,
        payload: payload as Json,
      });
    const named = await dup({ name: null });
    expect([named.status, named.body]).toEqual([400, { name: ['This field may not be null.'] }]);
    const list = await dup([1]);
    expect([list.status, list.body]).toEqual([
      400,
      { non_field_errors: ['Invalid data. Expected a dictionary, but got list.'] },
    ]);
  });

  it('duplicate empty batch', async () => {
    const batch = await makeBatch();
    const r = await api.json<Json>({ method: 'POST', url: `/api/v1/batches/${batch}/duplicate/` });
    expect(r.status).toBe(201);
    expect(r.body.image_count).toBe(0);
    expect(await orders(String(r.body.id))).toEqual({});
  });

  it('duplicate unauthenticated returns 401', async () => {
    const batch = await makeBatch();
    const r = await api.call({
      method: 'POST',
      url: `/api/v1/batches/${batch}/duplicate/`,
      session: false,
    });
    expect(r.statusCode).toBe(401);
  });

  it('duplicate nonexistent batch returns 404', async () => {
    const r = await api.call({
      method: 'POST',
      url: `/api/v1/batches/${dashed(hex())}/duplicate/`,
    });
    expect(r.statusCode).toBe(404);
  });
});

// ---- include_stats -----------------------------------------------------------------------------------------------

describe('include_stats', () => {
  const statsOf = async (batch: string) => {
    const r = await api.json<{ results: Json[] }>({
      method: 'GET',
      url: '/api/v1/batches/?include_stats=true',
    });
    expect(r.status).toBe(200);
    return r.body.results.find((b) => b.id === batch)!;
  };

  it('include_stats returns last_run_at and total_processed', async () => {
    const batch = await makeBatch('Stats Batch');
    const [image] = await sourceImages(1);
    await member(batch, image!, 0);
    const job = await insertJob(batch, { status: 'completed', completedAt: dbTime() });
    await insertOutput(image!, job);
    const stats = await statsOf(batch);
    expect(stats.total_processed).toBe(1);
    expect(stats.last_run_at).not.toBeNull();
    expect(Object.keys(stats).slice(-2)).toEqual(['last_run_at', 'total_processed']);
  });

  it('include_stats no jobs returns null and zero', async () => {
    const batch = await makeBatch('Stats Batch');
    expect(await statsOf(batch)).toMatchObject({ last_run_at: null, total_processed: 0 });
  });

  it('without include_stats no extra fields', async () => {
    const batch = await makeBatch('Stats Batch');
    const r = await api.json<{ results: Json[] }>({ method: 'GET', url: '/api/v1/batches/' });
    const data = r.body.results.find((b) => b.id === batch)!;
    expect(data).not.toHaveProperty('last_run_at');
    expect(data).not.toHaveProperty('total_processed');
  });

  it('total_processed counts only completed and partial jobs', async () => {
    const batch = await makeBatch('Stats Batch');
    const [image] = await sourceImages(1);
    await member(batch, image!, 0);
    for (const status of ['completed', 'failed', 'partial']) {
      const job = await insertJob(batch, {
        status,
        completedAt: status === 'failed' ? null : dbTime(),
      });
      await insertOutput(image!, job);
    }
    expect((await statsOf(batch)).total_processed).toBe(2);
  });

  it('last_run_at is most recent completed_at', async () => {
    const batch = await makeBatch('Stats Batch');
    await insertJob(batch, { status: 'completed', completedAt: '2026-12-01 10:00:00.000000' });
    await insertJob(batch, { status: 'completed', completedAt: '2026-12-01 12:00:00.000000' });
    expect((await statsOf(batch)).last_run_at).toBe('2026-12-01T12:00:00Z');
  });
});

// ---- the runs (GET /batches/{id}/runs/) -------------------------------------------------------------------------

describe('the batch runs', () => {
  it("lists the batch's jobs, newest first, with their output counts", async () => {
    const batch = await makeBatch();
    const [image] = await sourceImages(1);
    const older = await insertJob(batch, { status: 'completed', completedAt: dbTime() });
    const newer = await insertJob(batch, { status: 'failed' });
    await insertOutput(image!, older);
    await insertOutput(image!, older);
    const r = await api.json<Json[]>({ method: 'GET', url: `/api/v1/batches/${batch}/runs/` });
    expect(r.status).toBe(200);
    expect(r.body.map((j) => [j.id, j.output_count])).toEqual([
      [dashed(newer), 0],
      [dashed(older), 2],
    ]);
    expect(r.body[1]).toMatchObject({
      status: 'completed',
      progress_percent: 100,
      preset_name: null,
    });
    const empty = await makeBatch('Empty');
    expect((await api.json({ method: 'GET', url: `/api/v1/batches/${empty}/runs/` })).body).toEqual(
      [],
    );
  });
});

// ---- a batch end to end -----------------------------------------------------------------------------------------

describe('a batch end to end', () => {
  it('batch image_count correct', async () => {
    const batch = await makeBatch('Integration Batch');
    const ids = await sourceImages();
    await images(batch, 'POST', ids.map(dashed));
    expect((await batchRow(batch))!.image_count).toBe(3);
    expect(Object.keys(await orders(batch))).toHaveLength(3);
  });

  it('works the same with 1,100 images: added at once, copied, and processed', async () => {
    const [first] = await sourceImages(1);
    const row = await api.db
      .selectFrom('images_image')
      .selectAll()
      .where('id', '=', first!)
      .executeTakeFirstOrThrow();
    const ids = Array.from({ length: 1100 }, () => hex());
    for (let at = 0; at < ids.length; at += 200)
      await api.db
        .insertInto('images_image')
        .values(ids.slice(at, at + 200).map((id) => ({ ...row, id })))
        .execute();
    const batch = await makeBatch('Large');
    expect((await images(batch, 'POST', ids.map(dashed))).body).toEqual({
      added: 1100,
      image_count: 1100,
    });
    const url = `/api/v1/batches/${batch}/duplicate/`;
    expect((await api.json<Json>({ method: 'POST', url })).body.image_count).toBe(1100);
    const options = { output_format: 'png', quality: 90 };
    for (const source of [{ batch_id: batch }, { image_ids: ids.map(dashed) }]) {
      const payload = { ...options, ...source };
      expect((await api.json({ method: 'POST', url: '/api/v1/jobs/', payload })).status).toBe(201);
    }
  });
});

// ---- the value rules ----------------------------------------------------------------------------------------

describe('the value rules', () => {
  it('parseUuid reads every spelling of a UUID id', () => {
    const want = '0123456789abcdef0123456789abcdef';
    expect(parseUuid('01234567-89ab-cdef-0123-456789abcdef')).toBe(want);
    expect(parseUuid('{0123456789ABCDEF0123456789ABCDEF}')).toBe(want);
    expect(parseUuid('urn:uuid:0123456789abcdef0123456789abcdef')).toBe(want);
    expect(parseUuid('0123-4567-89ab-cdef-0123-4567-89ab-cdef')).toBe(want);
    expect(parseUuid(5)).toBe('0'.repeat(31) + '5');
    expect(parseUuid(true)).toBe('0'.repeat(31) + '1');
    expect(parseUuid(-1)).toBeNull();
    expect(parseUuid(1.5)).toBeNull();
    expect(parseUuid('0123456789abcdef0123456789abcdeg')).toBeNull();
    expect(parseUuid('0123456789abcdef0123456789abcde')).toBeNull();
    expect(parseUuid('0x23456789abcdef0123456789abcdef')).toBe(`00${want.slice(2)}`);
    expect(parseUuid('_123456789abcdef0123456789abcdef')).toBeNull();
    expect(parseUuid(null)).toBeNull();
  });

  it('jsonText is the stored text of a JSON value', () => {
    expect(jsonText('a')).toBe('a');
    expect(jsonText(null)).toBeNull();
    expect(jsonText(false)).toBe('False');
    expect(jsonText({ a: [1, null], b: 'x\ny\\' })).toBe("{'a': [1, None], 'b': 'x\\ny\\\\'}");
    expect(jsonText(['\t\u0001'])).toBe("['\\t\\x01']");
  });
});
