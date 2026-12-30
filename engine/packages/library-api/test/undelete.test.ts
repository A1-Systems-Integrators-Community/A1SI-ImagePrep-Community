// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies in tests are untyped JSON */
// Bringing a soft-deleted picture back: the deleted list, the 30 days, the organization, what is shown of a deleted
// picture and what is queued again.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createContext, purgeDeleted, RETENTION_MS } from '../src/index.js';
import { headerProbe } from '../src/probe.js';
import { makeLibraryApp, png, type TestApi } from './helpers.js';
import { addImage } from './add-image.js';

const DAY = 24 * 3600 * 1000;
let api: TestApi;
let queued: [string, readonly unknown[]][];
beforeEach(async () => {
  api = await makeLibraryApp();
  queued = [];
  api.deps.jobs.enqueue = (name, args) => {
    queued.push([name, args ?? []]);
    return Promise.resolve('1');
  };
});
afterEach(() => api.close());

const hex = (id: string) => id.replaceAll('-', '');
const at = (msAgo: number) =>
  new Date(api.deps.clock.now().getTime() - msAgo).toISOString().slice(0, 23).replace('T', ' ') +
  '000';

async function make(name: string, shade: number): Promise<string> {
  return (await addImage(api, name, png([shade, 0, 0]))).body.id as string;
}
const remove = (ids: string[]) =>
  api.json<any>({
    method: 'POST',
    url: '/api/v1/images/bulk-delete/',
    payload: { image_ids: ids },
  });
const restore = (ids: unknown) =>
  api.json<any>({
    method: 'POST',
    url: '/api/v1/images/bulk-restore/',
    payload: { image_ids: ids },
  });
const deletedList = () =>
  api.json<any>({ method: 'GET', url: '/api/v1/images/?is_deleted=true&include_count=true' });
const backdate = (id: string, msAgo: number) =>
  api.deps.db
    .updateTable('images_image')
    .set({ deleted_at: at(msAgo) })
    .where('id', '=', hex(id))
    .execute();
async function thumbnail(id: string, outputId: string, kind: 'thumbnail' | 'variant') {
  const key = `1/outputs/${id}/${outputId.slice(0, 4)}.webp`;
  await api.lib.put(key, Buffer.from('webp bytes'));
  await api.deps.db
    .insertInto('images_outputimage')
    .values({
      id: outputId,
      kind,
      file: key,
      preset_label: kind === 'thumbnail' ? 'thumbnail_200' : 'large',
      format: 'webp',
      width: 1,
      height: 1,
      file_size: 10,
      quality: null,
      ai_detection_score: null,
      ai_detection_engine: '',
      ai_score_details: '[]',
      quality_metrics: '{}',
      exif_data: '{}',
      created_at: at(0),
      job_id: null,
      source_id: hex(id),
    })
    .execute();
}

describe('POST /images/bulk-restore/', () => {
  it('leaves out a row whose file cannot be checked, and still serves the others', async () => {
    const a = await make('a.png', 1);
    const b = await make('b.png', 2);
    await remove([a, b]);
    // a key the storage refuses: `exists` throws, as it does on a permission or I/O error
    await api.deps.db
      .updateTable('images_image')
      .set({ file: '../private-name.png' })
      .where('id', '=', hex(a))
      .execute();

    const list = await deletedList();
    expect(list.status).toBe(200);
    expect([list.body.count, list.body.results.map((r: any) => r.id)]).toEqual([1, [b]]);
    const answer = await restore([a, b]);
    expect([answer.status, answer.body.restored_count]).toEqual([200, 1]);
    const logged = api.lines.filter((l) => l.startsWith('A deleted file'));
    expect(logged).toEqual(Array(2).fill('A deleted file could not be checked: StorageError'));
  });

  it('brings back what was deleted, and the deleted list says until when', async () => {
    const a = await make('a.png', 1);
    const b = await make('b.png', 2);
    await make('kept.png', 3);
    await remove([a, b]);

    const list = await deletedList();
    expect(list.body.count).toBe(2);
    expect(list.body.results.map((i: any) => i.id).sort()).toEqual([a, b].sort());
    expect(Date.parse(list.body.results[0].purge_at)).toBe(
      api.deps.clock.now().getTime() + RETENTION_MS,
    );

    const r = await restore([a, b]);
    expect(r.body).toEqual({ detail: '2 images restored.', restored_count: 2 });
    expect((await deletedList()).body.results).toEqual([]);
    const detail = await api.json<any>({ method: 'GET', url: `/api/v1/images/${a}/` });
    expect(detail.status).toBe(200);
    expect(detail.body.is_deleted).toBe(false);
    expect(detail.body).not.toHaveProperty('purge_at');
    expect((await restore([a, b])).body.restored_count).toBe(0);
  });

  it('takes only what is inside its 30 days; the purge takes the rest', async () => {
    const inside = await make('inside.png', 1);
    const out = await make('out.png', 2);
    await remove([inside, out]);
    await backdate(inside, RETENTION_MS - 1000);
    await backdate(out, RETENTION_MS);
    expect((await deletedList()).body.results.map((i: any) => i.id)).toEqual([inside]);
    expect((await restore([inside, out])).body.restored_count).toBe(1);
    const ctx = createContext(api.deps, { files: api.lib, probe: headerProbe });
    expect((await purgeDeleted(ctx, 1)).images).toBe(1);
  });

  // As after an old database backup is put back: the row says deleted, the purge already took the file.
  it('neither lists, counts nor restores one whose file is gone', async () => {
    const kept = await make('kept.png', 1);
    const bare = await make('bare.png', 2);
    await remove([kept, bare]);
    const row = await api.deps.db
      .selectFrom('images_image')
      .select('file')
      .where('id', '=', hex(bare))
      .executeTakeFirstOrThrow();
    await api.lib.delete(row.file);
    const list = await deletedList();
    expect(list.body.count).toBe(1);
    expect(list.body.results.map((i: any) => i.id)).toEqual([kept]);
    expect((await restore([kept, bare])).body.restored_count).toBe(1);
  });

  it("leaves another organization's", async () => {
    const theirs = await make('theirs.png', 1);
    await remove([theirs]);
    const org = await api.deps.db
      .insertInto('accounts_organization')
      .values({ name: 'Other', slug: 'other', is_active: 1, created_at: at(DAY) })
      .returning('id')
      .executeTakeFirstOrThrow();
    await api.deps.db
      .updateTable('images_image')
      .set({ organization_id: org.id })
      .where('id', '=', hex(theirs))
      .execute();
    expect((await restore([theirs])).body.restored_count).toBe(0);
    expect((await deletedList()).body.results).toEqual([]);
    const row = await api.deps.db
      .selectFrom('images_image')
      .select('is_deleted')
      .where('id', '=', hex(theirs))
      .executeTakeFirstOrThrow();
    expect(row.is_deleted).toBe(1);
  });

  it('asks for 1 to 500 ids, and for a session', async () => {
    for (const bad of [undefined, [], 'x']) expect((await restore(bad)).status).toBe(400);
    const many = await restore(Array.from({ length: 501 }, () => 'x'));
    expect(many.body.detail).toBe('Cannot bulk-restore more than 500 images at once.');
    expect((await restore(['not-an-id'])).body.restored_count).toBe(0);
    const anonymous = await api.call({
      method: 'POST',
      url: '/api/v1/images/bulk-restore/',
      payload: { image_ids: ['x'] },
      session: false,
    });
    expect(anonymous.statusCode).toBe(401);
  });

  it('queues the thumbnails and the score a deleted picture never got', async () => {
    const bare = await make('bare.png', 1);
    const done = await make('done.png', 2);
    await thumbnail(done, 'a'.repeat(32), 'thumbnail');
    await api.deps.db
      .updateTable('images_image')
      .set({ ai_score_updated_at: at(0) })
      .where('id', '=', hex(done))
      .execute();
    await remove([bare, done]);
    queued = [];
    await restore([bare, done]);
    expect(queued).toEqual([
      ['processing.generate_thumbnails', [bare, '1']],
      ['images.score_image', [bare, '1']],
    ]);
  });
});

describe('the files of a deleted picture', () => {
  it('serves its thumbnails for the deleted list, and nothing else', async () => {
    const id = await make('a.png', 1);
    await thumbnail(id, 'a'.repeat(32), 'thumbnail');
    await thumbnail(id, 'b'.repeat(32), 'variant');
    await remove([id]);
    const [row] = (await deletedList()).body.results;
    const signed = new URL(row.thumbnails['200']);
    const status = async (url: string, session = true) =>
      (await api.call({ method: 'GET', url, session })).statusCode;
    expect(await status(signed.pathname + signed.search, false)).toBe(200);
    expect(await status(signed.pathname)).toBe(200);
    const variant = `/api/v1/images/${id}/outputs/${'b'.repeat(8)}-${'b'.repeat(4)}-${'b'.repeat(4)}-${'b'.repeat(4)}-${'b'.repeat(12)}/file/`;
    expect(await status(variant)).toBe(404);
    expect(await status(`/api/v1/images/${id}/file/`)).toBe(404);
    expect(await status(`/api/v1/images/${id}/download/`)).toBe(404);
  });
});
