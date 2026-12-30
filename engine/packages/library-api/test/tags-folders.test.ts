// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies in tests are untyped JSON */
// Tag colours, folder views, folder actions and the tag routes: organization scoping, validation messages, moves and
// copies.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeLibraryApp, type TestApi } from './helpers.js';

let api: TestApi;
const OTHER_FOLDER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

beforeAll(async () => {
  api = await makeLibraryApp();
  // A second organization with a folder and a tag the signed-in user is not a member of.
  const { db } = api.deps;
  await db
    .insertInto('accounts_organization')
    .values({
      name: 'Other',
      slug: 'other',
      is_active: 1,
      created_at: '2026-01-01 00:00:00.000000',
    })
    .execute();
  await db
    .insertInto('images_folder')
    .values({
      id: OTHER_FOLDER.replaceAll('-', ''),
      name: 'Theirs',
      parent_id: null,
      organization_id: 2,
      created_by_id: null,
      created_at: '2026-01-01 00:00:00.000000',
      updated_at: '2026-01-01 00:00:00.000000',
    })
    .execute();
  await db
    .insertInto('images_tag')
    .values({ name: 'theirs', color: '#000000', organization_id: 2 })
    .execute();
});
afterAll(() => api.close());

const post = (url: string, payload: unknown) =>
  api.json<any>({ method: 'POST', url, payload: payload as object });
const patch = (url: string, payload: unknown) =>
  api.json<any>({ method: 'PATCH', url, payload: payload as object });
const get = (url: string) => api.json<any>({ method: 'GET', url });

describe('tags', () => {
  it('create, list, update, delete', async () => {
    const made = await post('/api/v1/tags/', { name: 'sunset' });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ name: 'sunset', color: '#6B7280' });
    const id = made.body.id;
    expect((await get('/api/v1/tags/')).body.map((t: any) => t.name)).toEqual(['sunset']);
    expect((await get(`/api/v1/tags/${id}/`)).body.name).toBe('sunset');
    expect((await patch(`/api/v1/tags/${id}/`, { color: '#FF8800' })).body.color).toBe('#FF8800');
    const both = await api.json<any>({
      method: 'PATCH',
      url: `/api/v1/tags/${id}/`,
      payload: { name: 'dusk', color: '#00ff00' },
    });
    expect(both.body).toEqual({ id, name: 'dusk', color: '#00ff00' });
    expect((await api.json({ method: 'DELETE', url: `/api/v1/tags/${id}/` })).status).toBe(204);
    expect((await get(`/api/v1/tags/${id}/`)).status).toBe(404);
  });

  it('refuses a bad colour with the message, a blank or a long name, and a duplicate', async () => {
    for (const color of ['red', '#12345', '#GGGGGG', '123456']) {
      const r = await post('/api/v1/tags/', { name: 'x', color });
      expect(r.status).toBe(400);
      expect(r.body.color).toEqual(['Must be a valid hex color (e.g. #FF5733)']);
    }
    expect((await post('/api/v1/tags/', { name: '' })).body).toEqual({
      name: ['This field may not be blank.'],
    });
    expect((await post('/api/v1/tags/', { name: 'n'.repeat(101) })).body.name[0]).toContain(
      'no more than 100',
    );
    expect((await post('/api/v1/tags/', {})).body).toEqual({ name: ['This field is required.'] });
    await post('/api/v1/tags/', { name: 'dup' });
    expect((await post('/api/v1/tags/', { name: 'dup' })).status).toBe(400);
  });

  it("never shows or changes another organization's tag", async () => {
    expect((await get('/api/v1/tags/')).body.some((t: any) => t.name === 'theirs')).toBe(false);
    expect((await get('/api/v1/tags/2/')).status).toBe(404);
    expect((await patch('/api/v1/tags/2/', { name: 'mine' })).status).toBe(404);
    expect((await api.json({ method: 'DELETE', url: '/api/v1/tags/2/' })).status).toBe(404);
    expect((await get('/api/v1/tags/abc/')).status).toBe(404);
  });

  it('needs a session and an organization', async () => {
    const r = await api.call({ method: 'GET', url: '/api/v1/tags/', session: false });
    expect(r.statusCode).toBe(401);
    const noOrg = await api.call({
      method: 'GET',
      url: '/api/v1/tags/',
      headers: { 'x-organization-id': '2' },
    });
    expect(noOrg.statusCode).toBe(403);
  });
});

describe('folders', () => {
  it('creates nested folders and counts them', async () => {
    const root = await post('/api/v1/folders/', { name: 'Trips' });
    expect(root.status).toBe(201);
    expect(root.body).toMatchObject({ parent: null, image_count: 0, subfolder_count: 0 });
    const child = await post('/api/v1/folders/', { name: 'Beach', parent: root.body.id });
    expect(child.body.parent).toBe(root.body.id);
    expect((await get(`/api/v1/folders/${root.body.id}/`)).body.subfolder_count).toBe(1);
    const roots = await get('/api/v1/folders/?parent=root');
    expect(roots.body.map((f: any) => f.name)).toContain('Trips');
    expect(roots.body.map((f: any) => f.name)).not.toContain('Beach');
    expect((await get(`/api/v1/folders/?parent=${root.body.id}`)).body).toHaveLength(1);
    expect((await get('/api/v1/folders/?parent=not-a-uuid')).body).toEqual([]);
  });

  it('validates the name and the parent, and keeps the organization out of reach', async () => {
    expect((await post('/api/v1/folders/', { name: '' })).body).toEqual({
      name: ['This field may not be blank.'],
    });
    expect((await post('/api/v1/folders/', { name: 'x', parent: 'nope' })).body.parent).toEqual([
      'Must be a valid UUID.',
    ]);
    const missing = await post('/api/v1/folders/', {
      name: 'x',
      parent: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    });
    expect(missing.body.parent[0]).toContain('does not exist');
    const theirs = await post('/api/v1/folders/', { name: 'x', parent: OTHER_FOLDER });
    expect(theirs.status).toBe(400);
    expect((await get(`/api/v1/folders/${OTHER_FOLDER}/`)).status).toBe(404);
    // the unique constraint never fires under no parent (NULLs are distinct): two root folders may share a name
    const top = await post('/api/v1/folders/', { name: 'Trips' });
    expect(top.status).toBe(201);
    expect((await post('/api/v1/folders/', { name: 'Trips' })).status).toBe(201);
    // under a parent it is refused with the field error
    expect((await post('/api/v1/folders/', { name: 'Kid', parent: top.body.id })).status).toBe(201);
    const dup = await post('/api/v1/folders/', { name: 'Kid', parent: top.body.id });
    expect(dup.status).toBe(400);
    expect(dup.body).toEqual({ name: ['A folder with this name already exists here.'] });
  });

  it('renames, refuses a cycle, and deletes with the subtree', async () => {
    const a = (await post('/api/v1/folders/', { name: 'A' })).body;
    const b = (await post('/api/v1/folders/', { name: 'B', parent: a.id })).body;
    expect((await patch(`/api/v1/folders/${a.id}/`, { name: 'A2' })).body.name).toBe('A2');
    const moved = await api.json<any>({
      method: 'PATCH',
      url: `/api/v1/folders/${b.id}/`,
      payload: { name: 'B2', parent: a.id },
    });
    expect(moved.body.name).toBe('B2');
    const cycle = await patch(`/api/v1/folders/${a.id}/`, { parent: b.id });
    expect(cycle.status).toBe(400);
    expect((await patch(`/api/v1/folders/${b.id}/`, { parent: null })).body.parent).toBeNull();
    expect((await api.json({ method: 'DELETE', url: `/api/v1/folders/${a.id}/` })).status).toBe(
      204,
    );
    expect((await get(`/api/v1/folders/${a.id}/`)).status).toBe(404);
    expect((await get(`/api/v1/folders/${b.id}/`)).status).toBe(200);
  });

  it('deleting a folder frees its images (SET_NULL), subfolders go with it', async () => {
    const f = (await post('/api/v1/folders/', { name: 'Doomed' })).body;
    const sub = (await post('/api/v1/folders/', { name: 'Sub', parent: f.id })).body;
    const { db } = api.deps;
    await db
      .insertInto('images_image')
      .values({
        id: 'c'.repeat(32),
        file: '1/x/y.png',
        filename: 'y.png',
        content_type: 'image/png',
        file_size: 1,
        content_hash: '',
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
        created_at: '2026-01-01 00:00:00.000000',
        folder_id: sub.id.replaceAll('-', ''),
        organization_id: 1,
        uploaded_by_id: 1,
      })
      .execute();
    await api.json({ method: 'DELETE', url: `/api/v1/folders/${f.id}/` });
    const row = await db
      .selectFrom('images_image')
      .select('folder_id')
      .where('id', '=', 'c'.repeat(32))
      .executeTakeFirstOrThrow();
    expect(row.folder_id).toBeNull();
    expect((await get(`/api/v1/folders/${sub.id}/`)).status).toBe(404);
  });

  it('move: to a parent, to the root, 404 for a missing parent, 400 for a descendant', async () => {
    const a = (await post('/api/v1/folders/', { name: 'MvA' })).body;
    const b = (await post('/api/v1/folders/', { name: 'MvB' })).body;
    const moved = await post(`/api/v1/folders/${b.id}/move/`, { parent_id: a.id });
    expect(moved.body.parent).toBe(a.id);
    expect((await post(`/api/v1/folders/${a.id}/move/`, { parent_id: b.id })).body.detail).toBe(
      'Cannot move folder into itself or a descendant.',
    );
    expect((await post(`/api/v1/folders/${a.id}/move/`, { parent_id: a.id })).status).toBe(400);
    expect((await post(`/api/v1/folders/${a.id}/move/`, { parent_id: OTHER_FOLDER })).status).toBe(
      404,
    );
    expect((await post(`/api/v1/folders/${b.id}/move/`, {})).body.parent).toBeNull();
  });

  it('duplicate names a copy, takes a name, and the bulk actions need ids', async () => {
    const a = (await post('/api/v1/folders/', { name: 'Orig' })).body;
    const copy = await post(`/api/v1/folders/${a.id}/duplicate/`, {});
    expect(copy.status).toBe(201);
    expect(copy.body.name).toBe('Orig (copy)');
    expect((await post(`/api/v1/folders/${a.id}/duplicate/`, { name: 'Named' })).body.name).toBe(
      'Named',
    );
    const dest = (await post('/api/v1/folders/', { name: 'Dest' })).body;
    const bulk = await post('/api/v1/folders/bulk-copy/', {
      folder_ids: [a.id],
      parent_id: dest.id,
    });
    expect(bulk.status).toBe(201);
    expect(bulk.body.copied).toBe(1);
    expect(bulk.body.folders[0].parent).toBe(dest.id);
    expect(
      (await post('/api/v1/folders/bulk-move/', { folder_ids: [copy.body.id], parent_id: dest.id }))
        .status,
    ).toBe(400);
    const mover = (await post('/api/v1/folders/', { name: 'Mover' })).body;
    const mv = await post('/api/v1/folders/bulk-move/', {
      folder_ids: [mover.id],
      parent_id: dest.id,
    });
    expect(mv.body).toEqual({ moved: 1, parent_id: dest.id });
    expect(
      (
        await post('/api/v1/folders/bulk-move/', {
          folder_ids: [dest.id],
          parent_id: bulk.body.folders[0].id,
        })
      ).status,
    ).toBe(400);
    expect((await post('/api/v1/folders/bulk-move/', {})).body.detail).toBe('folder_ids required.');
    expect((await post('/api/v1/folders/bulk-copy/', {})).status).toBe(400);
    expect(
      (await post('/api/v1/folders/bulk-copy/', { folder_ids: [a.id], parent_id: OTHER_FOLDER }))
        .status,
    ).toBe(404);
    expect(
      (await post('/api/v1/folders/bulk-move/', { folder_ids: [OTHER_FOLDER], parent_id: null }))
        .body.moved,
    ).toBe(0);
  });
});
