// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies in tests are untyped JSON */
// Display names are cleaned on every way in, and the reads a write depends on are made inside its transaction.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rawHandle } from '@imageprep/db';
import { makeLibraryApp, png, type TestApi } from './helpers.js';
import { addImage } from './add-image.js';

let api: TestApi;
beforeAll(async () => {
  api = await makeLibraryApp();
});
afterAll(async () => {
  await api.close();
});

const send = (method: 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  api.json<any>({ method, url, payload });

const HIDDEN = '\u202E\u200B\uFEFF\u2028\u0007';

describe('display names', () => {
  it("an image's PATCH filename loses the hidden characters", async () => {
    const id = (await addImage(api, 'a.png', png())).body.id;
    const r = await send('PATCH', `/api/v1/images/${id}/`, { filename: `pay${HIDDEN}gnp.exe` });
    expect(r.status).toBe(200);
    expect(r.body.filename).toBe('paygnp.exe');
    // nothing but hidden characters is blank; a NUL is still refused
    expect((await send('PATCH', `/api/v1/images/${id}/`, { filename: HIDDEN })).body).toEqual({
      filename: ['This field may not be blank.'],
    });
    expect((await send('PATCH', `/api/v1/images/${id}/`, { filename: 'a\0b' })).body).toEqual({
      filename: ['Null characters are not allowed.'],
    });
  });

  it('tag names, on create and rename', async () => {
    const tag = await send('POST', '/api/v1/tags/', { name: `red${HIDDEN}` });
    expect(tag.status).toBe(201);
    expect(tag.body.name).toBe('red');
    const renamed = await send('PATCH', `/api/v1/tags/${tag.body.id}/`, { name: `b${HIDDEN}lue` });
    expect(renamed.body.name).toBe('blue');
    const again = await send('PATCH', `/api/v1/tags/${tag.body.id}/`, { name: `\u200Bgreen` });
    expect(again.body.name).toBe('green');
    expect((await send('POST', '/api/v1/tags/', { name: HIDDEN })).body).toEqual({
      name: ['This field may not be blank.'],
    });
    // the cleaned name is the one checked for duplicates
    expect((await send('POST', '/api/v1/tags/', { name: `gr\u200Been` })).body).toEqual({
      name: ['A tag with this name already exists.'],
    });
  });

  it('folder names, on create, rename and copy', async () => {
    const folder = await send('POST', '/api/v1/folders/', { name: `Trips${HIDDEN}` });
    expect(folder.status).toBe(201);
    expect(folder.body.name).toBe('Trips');
    const renamed = await send('PATCH', `/api/v1/folders/${folder.body.id}/`, {
      name: `\u202EBeach`,
    });
    expect(renamed.body.name).toBe('Beach');
    const again = await send('PATCH', `/api/v1/folders/${folder.body.id}/`, { name: `Sea\u2029` });
    expect(again.body.name).toBe('Sea');
    const copy = await send('POST', `/api/v1/folders/${folder.body.id}/duplicate/`, {
      name: `Copy${HIDDEN}`,
    });
    expect(copy.status).toBe(201);
    expect(copy.body.name).toBe('Copy');
    // the default "<name> (copy)" only when the key is absent; "" is stored as ""
    const unnamed = await send('POST', `/api/v1/folders/${folder.body.id}/duplicate/`, {});
    expect(unnamed.body.name).toBe('Sea (copy)');
    const empty = await send('POST', `/api/v1/folders/${folder.body.id}/duplicate/`, { name: '' });
    expect(empty.status).toBe(201);
    expect(empty.body.name).toBe('');
    // the copy's name has no CharField: its hidden characters and a NUL are dropped silently
    const hidden = await send('POST', `/api/v1/folders/${folder.body.id}/duplicate/`, {
      name: `a\u0000b${HIDDEN}`,
    });
    expect(hidden.body.name).toBe('ab');
    expect((await send('POST', '/api/v1/folders/', { name: HIDDEN })).body).toEqual({
      name: ['This field may not be blank.'],
    });
  });
});

/** The SQL the connection runs while `fn` does, in order. */
async function statements(fn: () => Promise<unknown>): Promise<string[]> {
  const handle = rawHandle(api.deps.db as never);
  const prepare = handle.prepare.bind(handle);
  const seen: string[] = [];
  handle.prepare = ((sql: string) => {
    seen.push(sql.trim().toLowerCase());
    return prepare(sql);
  }) as typeof handle.prepare;
  try {
    await fn();
  } finally {
    handle.prepare = prepare;
  }
  return seen;
}

/** Every statement matching `pattern` runs between a `begin` and its `commit`. */
function insideTransaction(seen: string[], pattern: RegExp): void {
  const begin = seen.findIndex((s) => s.startsWith('begin'));
  const commit = seen.findIndex((s, i) => i > begin && s.startsWith('commit'));
  const hits = seen.flatMap((s, i) => (pattern.test(s) ? [i] : []));
  expect(begin).toBeGreaterThanOrEqual(0);
  expect(hits.length).toBeGreaterThan(0);
  for (const i of hits) {
    expect(i).toBeGreaterThan(begin);
    expect(i).toBeLessThan(commit);
  }
}

describe('reads inside their transaction', () => {
  it('an image PATCH checks the folder in the transaction that sets it', async () => {
    const id = (await addImage(api, 'b.png', png([1, 2, 3]))).body.id;
    const folder = (await send('POST', '/api/v1/folders/', { name: 'F7' })).body.id;
    let answer: any;
    const seen = await statements(async () => {
      answer = await send('PATCH', `/api/v1/images/${id}/`, { folder_id: folder });
    });
    expect(answer.status).toBe(200);
    expect(answer.body.folder).toBe(folder);
    insideTransaction(seen, /from "images_folder"/);
    // a folder that is gone is still the route's 400, and nothing changes
    const gone = await send('PATCH', `/api/v1/images/${id}/`, {
      folder_id: '00000000-0000-4000-8000-000000000000',
      notes: 'kept?',
    });
    expect(gone).toEqual({ status: 400, body: { detail: 'Folder not found.' } });
    expect((await api.json<any>({ method: 'GET', url: `/api/v1/images/${id}/` })).body.notes).toBe(
      '',
    );
  });

  it('a folder delete reads the tree it deletes in the same transaction', async () => {
    const top = (await send('POST', '/api/v1/folders/', { name: 'Top' })).body.id;
    const mid = (await send('POST', '/api/v1/folders/', { name: 'Mid', parent: top })).body.id;
    await send('POST', '/api/v1/folders/', { name: 'Low', parent: mid });
    const seen = await statements(async () => {
      expect((await send('DELETE', `/api/v1/folders/${top}/`)).status).toBe(204);
    });
    insideTransaction(seen, /select "id" from "images_folder" where "parent_id"/);
    const left = await api.json<any[]>({ method: 'GET', url: '/api/v1/folders/' });
    expect(left.body.map((f: any) => f.name)).not.toContain('Low');
  });
});
