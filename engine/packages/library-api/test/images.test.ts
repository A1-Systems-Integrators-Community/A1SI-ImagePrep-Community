// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies in tests are untyped JSON */
// Image routes, refusals and safety of what comes in, outputs count and output kinds (the parts that are the API's: the
// probe, the refusal codes and the limits). A module's kind of file: `parts.test.ts`.
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeLibraryApp, png, type TestApi } from './helpers.js';
import { addImage } from './add-image.js';

/** A JPEG that is only a header: SOI, an APP0, and an SOF0 with the size. */
export function jpeg(width = 64, height = 48): Buffer {
  const sof = Buffer.from([
    0xff,
    0xc0,
    0,
    17,
    8,
    height >> 8,
    height & 255,
    width >> 8,
    width & 255,
    3,
    1,
    0x22,
    0,
    2,
    0x11,
    1,
    3,
    0x11,
    1,
  ]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0]),
    sof,
    Buffer.from([0xff, 0xd9]),
  ]);
}

let api: TestApi;
beforeAll(async () => {
  api = await makeLibraryApp();
});
afterAll(async () => {
  await api.close();
});

const detailOf = async (id: string) =>
  (await api.json<any>({ method: 'GET', url: `/api/v1/images/${id}/` })).body;

describe('a picture brought in', () => {
  it('stores a PNG: row, file, links and the queued tasks', async () => {
    const queued: string[] = [];
    const local = await makeLibraryApp();
    local.deps.jobs.enqueue = async (name: string) => {
      queued.push(name);
      return 'q';
    };
    const data = png();
    const r = await addImage(local, 'My Photo.png', data);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      filename: 'My Photo.png',
      content_type: 'image/png',
      width: 40,
      height: 30,
      notes: '',
      file_size: data.length,
      outputs_count: 0,
      tags: [],
      exif_data: {},
    });
    expect(r.body.file_url).toMatch(
      /^http:\/\/127\.0\.0\.1:5000\/api\/v1\/images\/[0-9a-f-]{36}\/file\/\?sig=/,
    );
    expect(r.body.thumbnails).toEqual({ '96': null, '200': null, '400': null });
    expect(r.body.thumbnail_url).toBe(r.body.file_url);
    const key = (
      await local.deps.db.selectFrom('images_image').select('file').executeTakeFirstOrThrow()
    ).file;
    expect(key).toMatch(/^1\/[0-9a-f-]{36}\/My_Photo\.png$/);
    expect((await local.lib.read(key, 1e6)).equals(data)).toBe(true);
    expect(queued).toEqual(['processing.generate_thumbnails', 'images.score_image']);
    await local.close();
  });

  it('marks the same content in another folder as a duplicate', async () => {
    const data = png([1, 2, 3]);
    const folder = await api.json<any>({
      method: 'POST',
      url: '/api/v1/folders/',
      payload: { name: 'Twice' },
    });
    const first = await addImage(api, 'dup.png', data);
    const second = await addImage(api, 'dup.png', data, { folder_id: folder.body.id });
    expect(first.body.filename).toBe('dup.png');
    expect(second.body.filename).toBe('dup (Duplicate).png');
    const hash = createHash('sha256').update(data).digest('hex');
    const rows = await api.deps.db
      .selectFrom('images_image')
      .select('content_hash')
      .where('content_hash', '=', hash)
      .execute();
    expect(rows).toHaveLength(2);
  });

  it('takes tags and a folder', async () => {
    const tag = (
      await api.json<any>({ method: 'POST', url: '/api/v1/tags/', payload: { name: 'up' } })
    ).body;
    const folder = (
      await api.json<any>({ method: 'POST', url: '/api/v1/folders/', payload: { name: 'Up' } })
    ).body;
    const r = await addImage(api, 'a.png', png([9, 9, 9]), {
      tag_ids: [tag.id],
      folder_id: folder.id,
    });
    expect(r.body.tags.map((t: any) => t.name)).toEqual(['up']);
    expect(r.body.folder).toBe(folder.id);
  });

  it('refuses by code', async () => {
    const cases: [string, Buffer, string][] = [
      ['a.txt', Buffer.from('hello'), 'unsupported_type'],
      ['a.png', Buffer.from('not a png at all'), 'unsupported_type'],
      ['b.png', png().subarray(0, 24), 'invalid_image'],
      ['!!!', png(), 'invalid_filename'],
      ['a.jpg', jpeg(20000, 10), 'dimension_too_large'],
      ['b.jpg', jpeg(9000, 9000), 'too_many_pixels'],
      ['c.png', png([0, 0, 0], 0, 0), 'invalid_image'],
    ];
    for (const [name, data, code] of cases) {
      const r = await addImage(api, name, data);
      expect([name, r.body.code]).toEqual([name, code]);
    }
  });

  it('refuses a file past the limit', async () => {
    const small = await makeLibraryApp({ api: { limits: { maxFileSize: 1024 * 1024 } } });
    const big = Buffer.concat([png(), Buffer.alloc(2 * 1024 * 1024)]);
    expect((await addImage(small, 'big.png', big)).body.code).toBe('file_too_large');
    await small.close();
  });

  it('accepts JPEG, WebP, TIFF and AVIF headers, and links no TIFF original (A-32)', async () => {
    const webp = Buffer.concat([
      Buffer.from('RIFF'),
      Buffer.alloc(4),
      Buffer.from('WEBPVP8X'),
      Buffer.alloc(8),
      Buffer.from([9, 0, 0, 7, 0, 0]),
      Buffer.alloc(4),
    ]);
    expect((await addImage(api, 'w.webp', webp)).body).toMatchObject({
      width: 10,
      height: 8,
    });
    expect((await addImage(api, 'j.jpg', jpeg(100, 50))).body).toMatchObject({
      width: 100,
      height: 50,
    });
    const tiff = Buffer.alloc(64);
    tiff.write('II*\0', 0, 'latin1');
    tiff.writeUInt32LE(8, 4);
    tiff.writeUInt16LE(2, 8);
    tiff.writeUInt16LE(256, 10);
    tiff.writeUInt16LE(3, 12);
    tiff.writeUInt32LE(1, 14);
    tiff.writeUInt16LE(30, 18);
    tiff.writeUInt16LE(257, 22);
    tiff.writeUInt16LE(3, 24);
    tiff.writeUInt32LE(1, 26);
    tiff.writeUInt16LE(20, 30);
    // No browser draws a TIFF: no link to the original stands in for its missing thumbnail.
    expect((await addImage(api, 't.tif', tiff)).body).toMatchObject({
      width: 30,
      height: 20,
      content_type: 'image/tiff',
      file_url: null,
      thumbnail_url: null,
    });
    const avif = Buffer.concat([
      Buffer.from([0, 0, 0, 24]),
      Buffer.from('ftypavif'),
      Buffer.alloc(8),
      Buffer.from('ispe'),
      Buffer.alloc(4),
      Buffer.from([0, 0, 0, 16, 0, 0, 0, 12]),
    ]);
    expect((await addImage(api, 'a.avif', avif)).body).toMatchObject({
      width: 16,
      height: 12,
    });
  });
});

describe('list, detail, update, delete', () => {
  let ids: string[] = [];
  let beachId = 0;
  beforeAll(async () => {
    const tag = (
      await api.json<any>({ method: 'POST', url: '/api/v1/tags/', payload: { name: 'beach' } })
    ).body;
    beachId = tag.id;
    ids = [];
    for (const [i, name] of ['alpha.png', 'beta.png', 'gamma.png'].entries()) {
      const r = await addImage(api, name, png([i * 40, 5, 5], 10 + i, 10));
      ids.push(r.body.id);
      if (i === 1)
        await api.json({
          method: 'PATCH',
          url: `/api/v1/images/${r.body.id}/`,
          payload: { notes: 'a note about 100%' },
        });
    }
    await api.json({
      method: 'PATCH',
      url: `/api/v1/images/${ids[0]}/`,
      payload: { tag_ids: [tag.id] },
    });
  });

  it('lists newest first, with a cursor and filters', async () => {
    const all = (await api.json<any>({ method: 'GET', url: '/api/v1/images/?has_ai_score=false' }))
      .body;
    expect(all.next).toBeNull();
    expect(all.previous).toBeNull();
    expect(all.results.length).toBeGreaterThanOrEqual(3);
    const q = async (s: string) =>
      (await api.json<any>({ method: 'GET', url: `/api/v1/images/?${s}` })).body.results.map(
        (r: any) => r.filename,
      );
    expect(await q('search=alph')).toEqual(['alpha.png']);
    expect(await q('search=beach')).toEqual(['alpha.png']);
    expect(await q('search=100%25')).toEqual(['beta.png']);
    expect(await q('search=100_')).toEqual([]);
    expect(await q('content_type=image/bmp')).toEqual([]);
    expect(await q('has_ai_score=true')).toEqual([]);
    expect(await q('ai_score_min=0.5')).toEqual([]);
    expect(await q('ai_score_max=x')).not.toEqual([]);
    expect(await q('tags=abc')).not.toEqual([]);
    expect((await q('created_after=2999-01-01')).length).toBe(0);
    expect((await q('created_before=2999-01-01')).length).toBeGreaterThan(2);
    expect(await q('folder=root')).not.toEqual([]);
    expect(await q('folder=nope')).toEqual([]);
    // a name the list does not know filters nothing
    expect(await q('board=nope')).toEqual(await q(''));
    expect(await q('is_deleted=true')).toEqual([]);
    const tagFilter = (
      await api.json<any>({ method: 'GET', url: `/api/v1/images/?tags=${beachId}` })
    ).body.results;
    expect(tagFilter.map((r: any) => r.filename)).toEqual(['alpha.png']);
    const first = all.results[0];
    expect(Object.keys(first)).toEqual([
      'id',
      'organization',
      'uploaded_by',
      'uploaded_by_username',
      'folder',
      'filename',
      'content_type',
      'file_url',
      'thumbnail_url',
      'thumbnails',
      'file_size',
      'width',
      'height',
      'ai_detection_score',
      'ai_detection_engine',
      'ai_score_updated_at',
      'ai_score_details',
      'tags',
      'exif_data',
      'notes',
      'is_deleted',
      'outputs_count',
      'created_at',
    ]);
  });

  it('pages 50 at a time with next and previous links that round trip', async () => {
    const paged = await makeLibraryApp();
    const { db } = paged.deps;
    const rows = Array.from({ length: 120 }, (_, i) => ({
      id: i.toString(16).padStart(32, '0'),
      file: `1/x/${i}.png`,
      filename: `${i}.png`,
      content_type: 'image/png',
      file_size: 1,
      content_hash: `h${i}`,
      width: 1,
      height: 1,
      ai_detection_score: null,
      ai_detection_engine: '',
      ai_score_updated_at: null,
      ai_score_details: '[]',
      exif_data: '{}',
      notes: '',
      is_deleted: 0,
      deleted_at: null,
      // twelve rows share each timestamp, so the cursor must carry an offset
      created_at: `2026-01-01 00:00:${String(Math.floor(i / 12)).padStart(2, '0')}.000000`,
      folder_id: null,
      organization_id: 1,
      uploaded_by_id: 1,
    }));
    for (let i = 0; i < rows.length; i += 30)
      await db
        .insertInto('images_image')
        .values(rows.slice(i, i + 30))
        .execute();
    const names: string[] = [];
    let url: string | null = '/api/v1/images/';
    let pages = 0;
    let previous: string | null = null;
    while (url) {
      const page: any = (await paged.json<any>({ method: 'GET', url })).body;
      names.push(...page.results.map((r: any) => r.filename));
      pages += 1;
      previous = page.previous;
      url = page.next ? page.next.replace('http://127.0.0.1:5000', '') : null;
    }
    expect(pages).toBe(3);
    expect(new Set(names).size).toBe(120);
    expect(previous).not.toBeNull();
    const back: any = (
      await paged.json<any>({ method: 'GET', url: previous!.replace('http://127.0.0.1:5000', '') })
    ).body;
    expect(back.results).toHaveLength(50);
    expect(
      (
        await paged.json({
          method: 'GET',
          url: `/api/v1/images/?cursor=${Buffer.from('o=abc').toString('base64')}`,
        })
      ).status,
    ).toBe(404);
    await paged.close();
  });

  it('detail carries outputs and history; PATCH validates', async () => {
    const d = await detailOf(ids[0]!);
    expect(d).toMatchObject({ outputs: [], processing_history: [] });
    const set = (payload: object) =>
      api.json<any>({ method: 'PATCH', url: `/api/v1/images/${ids[1]}/`, payload });
    expect((await set({ filename: 'x/y.png' })).body.detail).toBe(
      'Filename must not contain path separators.',
    );
    expect((await set({ filename: '' })).body).toEqual({
      filename: ['This field may not be blank.'],
    });
    expect((await set({ filename: 'renamed.png', notes: 'n' })).body).toMatchObject({
      filename: 'renamed.png',
      notes: 'n',
    });
    expect((await set({ folder_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' })).body.detail).toBe(
      'Folder not found.',
    );
    expect((await set({ folder_id: 'x' })).body.folder_id).toEqual(['Must be a valid UUID.']);
    const folder = (
      await api.json<any>({ method: 'POST', url: '/api/v1/folders/', payload: { name: 'Pf' } })
    ).body;
    expect((await set({ folder_id: folder.id })).body.folder).toBe(folder.id);
    expect((await set({ folder_id: null })).body.folder).toBeNull();
    expect((await set({ tag_ids: [999] })).body.tags).toEqual([]);
    expect((await api.json({ method: 'GET', url: '/api/v1/images/not-an-id/' })).status).toBe(404);
  });

  it('soft delete keeps deleted_at on a second delete; bulk actions validate', async () => {
    const victim = (await addImage(api, 'victim.png', png([3, 3, 3], 5, 5))).body.id;
    expect((await api.json({ method: 'DELETE', url: `/api/v1/images/${victim}/` })).status).toBe(
      204,
    );
    const row = () =>
      api.deps.db
        .selectFrom('images_image')
        .select('deleted_at')
        .where('id', '=', victim.replaceAll('-', ''))
        .executeTakeFirstOrThrow();
    const stamp = (await row()).deleted_at;
    expect(stamp).not.toBeNull();
    expect(
      (await api.json({ method: 'DELETE', url: `/api/v1/images/${victim}/?is_deleted=true` }))
        .status,
    ).toBe(204);
    expect((await row()).deleted_at).toBe(stamp);
    expect((await api.json({ method: 'GET', url: `/api/v1/images/${victim}/` })).status).toBe(404);
    expect(
      (
        await api.json<any>({ method: 'GET', url: '/api/v1/images/?is_deleted=true' })
      ).body.results.map((r: any) => r.id),
    ).toContain(victim);
    const post = (url: string, payload: object) => api.json<any>({ method: 'POST', url, payload });
    expect((await post('/api/v1/images/bulk-delete/', {})).body.detail).toBe(
      'image_ids is required.',
    );
    expect(
      (await post('/api/v1/images/bulk-delete/', { image_ids: Array(501).fill(victim) })).status,
    ).toBe(400);
    expect(
      (await post('/api/v1/images/bulk-delete/', { image_ids: [victim, 'junk'] })).body,
    ).toEqual({ detail: '0 images deleted.', deleted_count: 0 });
    const tag = (
      await api.json<any>({ method: 'POST', url: '/api/v1/tags/', payload: { name: 'bulk' } })
    ).body;
    expect((await post('/api/v1/images/bulk-tag/', { image_ids: ids })).body.detail).toBe(
      'Both image_ids and tag_ids are required.',
    );
    expect(
      (
        await post('/api/v1/images/bulk-tag/', {
          image_ids: Array(501).fill(ids[0]),
          tag_ids: [tag.id],
        })
      ).status,
    ).toBe(400);
    expect(
      (await post('/api/v1/images/bulk-tag/', { image_ids: ids, tag_ids: [tag.id, 999] })).body
        .detail,
    ).toBe('One or more tag IDs are invalid for this organization.');
    const tagged = await post('/api/v1/images/bulk-tag/', { image_ids: ids, tag_ids: [tag.id] });
    expect(tagged.body).toEqual({ detail: 'Tags applied to 3 images.', updated_count: 3 });
    await post('/api/v1/images/bulk-tag/', { image_ids: ids, tag_ids: [tag.id] });
    expect((await detailOf(ids[2]!)).tags.map((t: any) => t.name)).toEqual(['bulk']);
    const folder = (
      await api.json<any>({ method: 'POST', url: '/api/v1/folders/', payload: { name: 'Bm' } })
    ).body;
    expect((await post('/api/v1/images/bulk-move/', {})).body.detail).toBe('image_ids required.');
    expect(
      (
        await post('/api/v1/images/bulk-move/', {
          image_ids: ids,
          folder_id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
        })
      ).status,
    ).toBe(404);
    expect(
      (await post('/api/v1/images/bulk-move/', { image_ids: ids, folder_id: folder.id })).body,
    ).toEqual({ moved: 3, folder_id: folder.id });
    expect((await post('/api/v1/images/bulk-delete/', { image_ids: ids })).body.deleted_count).toBe(
      3,
    );
  });

  it('outputs, history and batches of an image', async () => {
    const id = (await addImage(api, 'out.png', png([4, 4, 4], 6, 6))).body.id;
    const hex = id.replaceAll('-', '');
    const { db } = api.deps;
    const out = (kind: string, n: number) => ({
      id: String(n).repeat(32),
      kind,
      file: `1/outputs/${id}/${n}.webp`,
      preset_label: kind === 'thumbnail' ? 'thumbnail_96' : 'Web',
      format: 'webp',
      width: 96,
      height: 96,
      file_size: 3,
      quality: 80,
      ai_detection_score: null,
      ai_detection_engine: '',
      ai_score_details: '[]',
      quality_metrics: '{"ssim":1}',
      exif_data: '{}',
      created_at: `2026-01-01 00:00:0${n}.000000`,
      job_id: null,
      source_id: hex,
    });
    await db
      .insertInto('images_outputimage')
      .values([out('variant', 1), out('thumbnail', 2)])
      .execute();
    await db
      .insertInto('processing_processinghistory')
      .values({
        id: '7'.repeat(32),
        operation: 'resize',
        parameters: '{"w":1}',
        status: 'success',
        error_message: '',
        duration_ms: 5,
        created_at: '2026-01-01 00:00:01.500000',
        image_id: hex,
        output_id: '1'.repeat(32),
        job_id: null,
      })
      .execute();
    const outputs = (await api.json<any>({ method: 'GET', url: `/api/v1/images/${id}/outputs/` }))
      .body;
    expect(outputs).toHaveLength(1);
    expect(outputs[0]).toMatchObject({
      preset_label: 'Web',
      quality_metrics: { ssim: 1 },
      job: null,
    });
    const d = await detailOf(id);
    expect(d.outputs_count).toBe(1);
    expect(d.thumbnails['96']).toContain('/outputs/22222222-2222-2222-2222-222222222222/file/');
    expect(d.thumbnail_url).toBe(d.thumbnails['96']);
    const history = (await api.json<any>({ method: 'GET', url: `/api/v1/images/${id}/history/` }))
      .body;
    expect(history[0]).toMatchObject({
      operation: 'resize',
      parameters: { w: 1 },
      created_at: '2026-01-01T00:00:01.500000+00:00',
    });
    await db
      .insertInto('batches_batch')
      .values({
        id: '9'.repeat(32),
        name: 'B',
        description: '',
        image_count: 1,
        created_at: '2026-01-01 00:00:00.000000',
        updated_at: '2026-01-01 00:00:00.000000',
        created_by_id: 1,
        organization_id: 1,
      })
      .execute();
    await db
      .insertInto('batches_batchimage')
      .values({
        order: 0,
        added_at: '2026-01-01 00:00:00.000000',
        batch_id: '9'.repeat(32),
        image_id: hex,
      })
      .execute();
    const batches = (await api.json<any>({ method: 'GET', url: `/api/v1/images/${id}/batches/` }))
      .body;
    expect(batches).toMatchObject([{ name: 'B', image_count: 1, created_by: 1 }]);
    // a batch whose creator is gone (created_by null) is still listed: a left join, not an inner one
    await db
      .insertInto('batches_batch')
      .values({
        id: '8'.repeat(32),
        name: 'Orphan',
        description: '',
        image_count: 1,
        created_at: '2026-01-02 00:00:00.000000',
        updated_at: '2026-01-02 00:00:00.000000',
        created_by_id: null,
        organization_id: 1,
      })
      .execute();
    await db
      .insertInto('batches_batchimage')
      .values({
        order: 0,
        added_at: '2026-01-02 00:00:00.000000',
        batch_id: '8'.repeat(32),
        image_id: hex,
      })
      .execute();
    const both = (await api.json<any>({ method: 'GET', url: `/api/v1/images/${id}/batches/` }))
      .body;
    expect(both).toHaveLength(2);
    expect(both.find((b: any) => b.name === 'Orphan')).toMatchObject({
      created_by: null,
      created_by_username: null,
    });
    expect(
      (
        await api.json({
          method: 'GET',
          url: '/api/v1/images/99999999-9999-4999-8999-999999999999/outputs/',
        })
      ).status,
    ).toBe(404);
  });
});

// Values the database cannot read are not a 500 (the contract fuzz found the class).
describe('the image list, on unreadable values', () => {
  const list = (query: string) => api.json<any>({ method: 'GET', url: `/api/v1/images/?${query}` });

  it('A-26: a tag number past a database integer matches nothing', async () => {
    const r = await list('tags=99999999999999999999');
    expect([r.status, r.body.results]).toEqual([200, []]);
  });

  it.each(['p=abc', 'p=', 'p=2026-13-45'])(
    'A-27: a cursor position that is no date (%s) is a page, not a 500',
    async (text) => {
      const r = await list(`cursor=${Buffer.from(text).toString('base64')}`);
      expect(r.status).toBe(200);
    },
  );
});

describe('GET /images/?include_count=true', () => {
  it('counts the whole filtered list, not the page', async () => {
    for (let i = 0; i < 52; i++) await addImage(api, `count_${i}.png`, png([i, 77, 1]));
    await addImage(api, 'other.png', png([60, 77, 1]));
    type Page = { results: unknown[]; count?: number; next: string | null };
    const get = async (url: string) => (await api.json<Page>({ method: 'GET', url })).body;
    const first = await get('/api/v1/images/?include_count=true&search=count_');
    expect([first.results.length, first.count]).toEqual([50, 52]);
    const next = new URL(first.next!);
    expect((await get(`${next.pathname}${next.search}`)).count).toBe(52);
    expect(await get('/api/v1/images/')).not.toHaveProperty('count');
  });
});
