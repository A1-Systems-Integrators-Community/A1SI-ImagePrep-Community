// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies in tests are untyped JSON */
// Downloads and variant downloads, the file proxy and the ZIPs: signed links, tenant checks, headers, names inside the
// ZIPs.
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readZip } from '@imageprep/storage';
import { makeLibraryApp, png, type TestApi } from './helpers.js';
import { addImage } from './add-image.js';

let api: TestApi;
let imageId: string;
let hex: string;
const data = png([10, 20, 30], 12, 8);

async function zipEntries(body: Buffer): Promise<{ name: string; data: Buffer }[]> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'zipcheck-'));
  const file = path.join(dir, 'z.zip');
  await writeFile(file, body);
  const handle = await open(file, 'r');
  try {
    const reader = await readZip(handle, { maxEntries: 1000 });
    const out = [];
    for (const info of await reader.list()) {
      const chunks: Buffer[] = [];
      for await (const c of reader.openEntry(info)) chunks.push(Buffer.from(c));
      out.push({ name: info.name, data: Buffer.concat(chunks) });
    }
    return out;
  } finally {
    await handle.close();
    await rm(dir, { recursive: true, force: true });
  }
}

const output = (n: number, label: string, w: number, h: number, format = 'webp') => ({
  id: String(n).repeat(32),
  kind: 'variant',
  file: `1/outputs/${imageId}/${n}.${format}`,
  preset_label: label,
  format,
  width: w,
  height: h,
  file_size: 4,
  quality: 80,
  ai_detection_score: null,
  ai_detection_engine: '',
  ai_score_details: '[]',
  quality_metrics: '{}',
  exif_data: '{}',
  created_at: `2026-01-01 00:00:0${n}.000000`,
  job_id: null,
  source_id: hex,
});

beforeAll(async () => {
  api = await makeLibraryApp();
  const r = await addImage(api, 'My Photo.png', data);
  imageId = r.body.id;
  hex = imageId.replaceAll('-', '');
  const outs = [
    output(1, 'Twitter/X Post', 1200, 675),
    output(2, 'Twitter/X Post', 1200, 675),
    output(3, 'Responsive 1280w', 1280, 720),
  ];
  for (const o of outs) await api.lib.put(o.file, Buffer.from(`out${o.id[0]}`));
  await api.deps.db.insertInto('images_outputimage').values(outs).execute();
});
afterAll(() => api.close());

const signedPath = async (): Promise<string> => {
  const body = (await api.json<any>({ method: 'GET', url: `/api/v1/images/${imageId}/` })).body;
  return body.file_url.replace('http://127.0.0.1:5000', '');
};

describe('the file proxy', () => {
  it('serves the original to a signed link with no session', async () => {
    const link = await signedPath();
    const r = await api.call({ method: 'GET', url: link, session: false });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('image/png');
    expect(r.headers['content-disposition']).toBe(
      'inline; filename="My_Photo.png"'.replace('My_Photo', 'My Photo'),
    );
    expect(r.headers['cache-control']).toBe('private, max-age=3600');
    expect(Buffer.from(r.rawPayload).equals(data)).toBe(true);
  });

  it('refuses a link for another path, a forged one, a stale generation, and an unknown image', async () => {
    const link = await signedPath();
    const sig = new URL(`http://x${link}`).searchParams.get('sig')!;
    const other = await api.call({
      method: 'GET',
      url: `/api/v1/images/${imageId}/outputs/${'1'.repeat(8)}-1111-1111-1111-${'1'.repeat(12)}/file/?sig=${encodeURIComponent(sig)}`,
      session: false,
    });
    expect(other.statusCode).toBe(401);
    expect(other.headers['www-authenticate']).toBe('Bearer');
    expect(JSON.parse(other.body)).toEqual({ detail: 'Invalid or expired file link' });
    const forged = await api.call({
      method: 'GET',
      url: `/api/v1/images/${imageId}/file/?sig=${sig.slice(0, -2)}xx`,
      session: false,
    });
    expect(forged.statusCode).toBe(401);
    const ghost = '99999999-9999-4999-8999-999999999999';
    const signed = (api.deps as any).__none;
    void signed;
    expect(
      (
        await api.call({
          method: 'GET',
          url: `/api/v1/images/${ghost}/file/?sig=${encodeURIComponent(sig)}`,
          session: false,
        })
      ).statusCode,
    ).toBe(401);
    // the generation moves on (a lock): every earlier link dies
    await api.deps.db.updateTable('accounts_localaccount').set({ generation: 99 }).execute();
    expect((await api.call({ method: 'GET', url: link, session: false })).statusCode).toBe(401);
    await api.deps.db.updateTable('accounts_localaccount').set({ generation: 1 }).execute();
    expect((await api.call({ method: 'GET', url: link, session: false })).statusCode).toBe(200);
  });

  it('a session works without a link, with or without the organization header; a token in the query does not', async () => {
    const withOrg = await api.call({ method: 'GET', url: `/api/v1/images/${imageId}/file/` });
    expect(withOrg.statusCode).toBe(200);
    const noHeader = await api.call({
      method: 'GET',
      url: `/api/v1/images/${imageId}/file/`,
      headers: { 'x-organization-id': '' },
    });
    expect(noHeader.statusCode).toBe(200);
    const wrongOrg = await api.call({
      method: 'GET',
      url: `/api/v1/images/${imageId}/file/`,
      headers: { 'x-organization-id': '7' },
    });
    expect(wrongOrg.statusCode).toBe(404);
    const anon = await api.call({
      method: 'GET',
      url: `/api/v1/images/${imageId}/file/`,
      session: false,
    });
    expect(anon.statusCode).toBe(401);
    expect(JSON.parse(anon.body).detail).toBe('Authentication required');
    const queryToken = await api.call({
      method: 'GET',
      url: `/api/v1/images/${imageId}/file/?token=${api.headers.authorization!.slice(7)}`,
      session: false,
    });
    expect(queryToken.statusCode).toBe(401);
    const badBearer = await api.call({
      method: 'GET',
      url: `/api/v1/images/${imageId}/file/`,
      headers: { authorization: 'Bearer nope' },
    });
    expect(badBearer.statusCode).toBe(401);
    expect((await api.call({ method: 'GET', url: '/api/v1/images/zzz/file/' })).statusCode).toBe(
      404,
    );
  });

  it('serves an output with the name it has in the ZIPs, and 404s a missing one', async () => {
    const r = await api.call({
      method: 'GET',
      url: `/api/v1/images/${imageId}/outputs/${'1'.repeat(8)}-1111-1111-1111-${'1'.repeat(12)}/file/`,
    });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('image/webp');
    expect(r.headers['content-disposition']).toBe(
      'inline; filename="My Photo_Twitter-X Post_1200x675.webp"',
    );
    expect(r.body).toBe('out1');
    const nope = await api.call({
      method: 'GET',
      url: `/api/v1/images/${imageId}/outputs/${'8'.repeat(8)}-8888-8888-8888-${'8'.repeat(12)}/file/`,
    });
    expect(nope.statusCode).toBe(404);
    // a stored file that is gone is a 404, not a 500
    await api.lib.delete(`1/outputs/${imageId}/2.webp`);
    expect(
      (
        await api.call({
          method: 'GET',
          url: `/api/v1/images/${imageId}/outputs/${'2'.repeat(8)}-2222-2222-2222-${'2'.repeat(12)}/file/`,
        })
      ).statusCode,
    ).toBe(404);
    await api.lib.put(`1/outputs/${imageId}/2.webp`, Buffer.from('out2'));
  });

  it('serves an original as the type it was stored with, and any type the library does not write as PNG', async () => {
    const id = imageId.replaceAll('-', '');
    const servedAs = async (content_type: string) => {
      await api.deps.db
        .updateTable('images_image')
        .set({ content_type })
        .where('id', '=', id)
        .execute();
      const r = await api.call({ method: 'GET', url: `/api/v1/images/${imageId}/file/` });
      expect([r.statusCode, r.rawPayload.equals(data)]).toEqual([200, true]);
      return r.headers['content-type'];
    };
    for (const type of ['image/jpeg', 'image/webp', 'image/avif', 'image/tiff', 'image/png'])
      expect(await servedAs(type)).toBe(type);
    // a page would run these, or draw nothing: whatever the column holds, the browser is told a picture
    for (const type of ['text/html', 'image/svg+xml', 'application/pdf', ''])
      expect(await servedAs(type), type).toBe('image/png');
    await servedAs('image/png');
  });
});

describe('downloads', () => {
  it('the original is an attachment under its name', async () => {
    const r = await api.call({ method: 'GET', url: `/api/v1/images/${imageId}/download/` });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-disposition']).toBe('attachment; filename="My Photo.png"');
    expect(r.headers['content-type']).toBe('image/png');
    expect(Buffer.from(r.rawPayload).equals(data)).toBe(true);
    expect(
      (
        await api.call({
          method: 'GET',
          url: '/api/v1/images/99999999-9999-4999-8999-999999999999/download/',
        })
      ).statusCode,
    ).toBe(404);
    await api.lib.delete(
      `${(await api.deps.db.selectFrom('images_image').select('file').where('id', '=', hex).executeTakeFirstOrThrow()).file}`,
    );
    const gone = await api.call({ method: 'GET', url: `/api/v1/images/${imageId}/download/` });
    expect(JSON.parse(gone.body).detail).toBe('The file is not available.');
    await api.lib.put(`1/${imageId}/My_Photo.png`, data);
  });

  it('the variants ZIP names each output once, oldest first', async () => {
    const r = await api.call({
      method: 'GET',
      url: `/api/v1/images/${imageId}/download-variants/`,
    });
    expect(r.headers['content-type']).toBe('application/zip');
    expect(r.headers['content-disposition']).toBe('attachment; filename="My Photo_variants.zip"');
    const entries = await zipEntries(Buffer.from(r.rawPayload));
    expect(entries.map((e) => e.name)).toEqual([
      'My Photo_Twitter-X Post_1200x675.webp',
      'My Photo_Twitter-X Post_1200x675 (2).webp',
      'My Photo_Responsive 1280w_1280x720.webp',
    ]);
    expect(entries.map((e) => e.data.toString())).toEqual(['out1', 'out2', 'out3']);
    const lone = await addImage(api, 'lone.png', png([1, 1, 1], 5, 5));
    expect(
      (await api.call({ method: 'GET', url: `/api/v1/images/${lone.body.id}/download-variants/` }))
        .statusCode,
    ).toBe(404);
  });

  it('batch ZIP and platform bundle', async () => {
    const { db } = api.deps;
    const second = await addImage(api, 'My Photo.png', png([5, 5, 5], 7, 7));
    const hex2 = second.body.id.replaceAll('-', '');
    const batch = {
      id: '9'.repeat(32),
      name: 'Summer 2026',
      description: '',
      image_count: 2,
      created_at: '2026-01-01 00:00:00.000000',
      updated_at: '2026-01-01 00:00:00.000000',
      created_by_id: 1,
      organization_id: 1,
    };
    await db.insertInto('batches_batch').values(batch).execute();
    await db
      .insertInto('batches_batchimage')
      .values([
        { order: 0, added_at: '2026-01-01 00:00:00.000000', batch_id: batch.id, image_id: hex },
        { order: 1, added_at: '2026-01-01 00:00:00.000000', batch_id: batch.id, image_id: hex2 },
      ])
      .execute();
    const r = await api.call({
      method: 'GET',
      url: `/api/v1/batches/${'9'.repeat(8)}-9999-9999-9999-${'9'.repeat(12)}/download/`,
    });
    expect(r.headers['content-disposition']).toBe('attachment; filename="Summer_2026.zip"');
    const names = (await zipEntries(Buffer.from(r.rawPayload))).map((e) => e.name);
    expect(names).toEqual([
      'originals/My Photo.png',
      'processed/My Photo.png/My Photo_Twitter-X Post_1200x675.webp',
      'processed/My Photo.png/My Photo_Twitter-X Post_1200x675 (2).webp',
      'processed/My Photo.png/My Photo_Responsive 1280w_1280x720.webp',
      'originals/My Photo (2).png',
    ]);
    const bundle = await api.call({
      method: 'GET',
      url: `/api/v1/batches/${'9'.repeat(8)}-9999-9999-9999-${'9'.repeat(12)}/download/Twitter/`,
    });
    expect(bundle.headers['content-disposition']).toBe(
      'attachment; filename="Summer_2026_twitter.zip"',
    );
    const bundled = (await zipEntries(Buffer.from(bundle.rawPayload))).map((e) => e.name);
    // the responsive 1280x720 output is YouTube's size by chance: never taken for another platform
    expect(bundled).toEqual([
      'twitter/My Photo_twitter_post.webp',
      'twitter/My Photo_twitter_post (2).webp',
      'twitter/My Photo.png',
    ]);
    const yt = (
      await zipEntries(
        Buffer.from(
          (
            await api.call({
              method: 'GET',
              url: `/api/v1/batches/${'9'.repeat(8)}-9999-9999-9999-${'9'.repeat(12)}/download/youtube/`,
            })
          ).rawPayload,
        ),
      )
    ).map((e) => e.name);
    expect(yt).toEqual(['youtube/My Photo.png', 'youtube/My Photo (2).png']);
    const unknown = await api.json<any>({
      method: 'GET',
      url: `/api/v1/batches/${'9'.repeat(8)}-9999-9999-9999-${'9'.repeat(12)}/download/myspace/`,
    });
    expect(unknown.status).toBe(400);
    expect(unknown.body.detail).toBe(
      "Unknown platform 'myspace'. Available: facebook, instagram, linkedin, pinterest, tiktok, twitter, youtube",
    );
    // a name every object has is not a platform
    for (const name of ['constructor', '__proto__', 'toString']) {
      const inherited = await api.call({
        method: 'GET',
        url: `/api/v1/batches/${'9'.repeat(8)}-9999-9999-9999-${'9'.repeat(12)}/download/${name}/`,
      });
      expect(inherited.statusCode).toBe(400);
    }
    expect(
      (
        await api.json({
          method: 'GET',
          url: '/api/v1/batches/99999999-9999-4999-8999-999999999999/download/',
        })
      ).status,
    ).toBe(404);
    await db
      .insertInto('batches_batch')
      .values({ ...batch, id: '8'.repeat(32), name: 'Empty' })
      .execute();
    const empty = await api.json<any>({
      method: 'GET',
      url: `/api/v1/batches/${'8'.repeat(8)}-8888-8888-8888-${'8'.repeat(12)}/download/`,
    });
    expect(empty).toMatchObject({ status: 400, body: { detail: 'Batch contains no images.' } });
  });

  it('a file missing from the library is left out of the ZIP, not a corrupt entry', async () => {
    await api.lib.delete(`1/outputs/${imageId}/3.webp`);
    const r = await api.call({
      method: 'GET',
      url: `/api/v1/images/${imageId}/download-variants/`,
    });
    const entries = await zipEntries(Buffer.from(r.rawPayload));
    expect(entries).toHaveLength(2);
    expect(api.lines.some((l) => l.includes('left out'))).toBe(true);
  });
});
