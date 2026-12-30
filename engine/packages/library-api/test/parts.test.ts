// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies in tests are untyped JSON */
// What a module adds to the library, with the made-up one of `sketch.ts`, at every door a file or a row goes through: a
// kind of original, fields and filters of the picture list, and rows that are deleted and purged as pictures are.
// (`bundle.test.ts` has the `.imageprep` file, `folder-scan.test.ts` the walk.)
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { sql } from 'kysely';
import { afterEach, describe, expect, it } from 'vitest';
import { HttpError } from '@imageprep/contract';
import {
  createContext,
  expiredOrganizations,
  headerProbe,
  HEAD_LENGTH,
  IMAGE_FIELDS,
  lostDeleted,
  purgeDeleted,
  undelete,
  type FileKind,
  type LibraryPart,
} from '../src/index.js';
import { addImage } from './add-image.js';
import { makeLibraryApp, png, writeTemp, type TestApi } from './helpers.js';
import { boardIds, insertBoard, sketch, sketches } from './sketch.js';

const contract = JSON.parse(
  readFileSync(new URL('../../contract/openapi.json', import.meta.url), 'utf8'),
) as { components: { schemas: Record<string, { properties: object }> } };

const open: TestApi[] = [];
afterEach(async () => {
  for (const api of open.splice(0)) await api.close();
});

/** The app with the module in it, its kind of file changed by `change`. */
async function withSketches(
  change: Partial<FileKind> = {},
  options: Parameters<typeof makeLibraryApp>[0] = {},
): Promise<TestApi> {
  const api = await makeLibraryApp({ parts: [sketches(change)], ...options });
  open.push(api);
  return api;
}
async function plain(): Promise<TestApi> {
  const api = await makeLibraryApp();
  open.push(api);
  return api;
}
const stored = (api: TestApi) => api.deps.db.selectFrom('images_image').selectAll().execute();

describe('a module’s kind of original', () => {
  it('comes in unread: its own type, no size, no link before it has a thumbnail, and the usual tasks', async () => {
    const api = await withSketches();
    const queued: string[] = [];
    api.deps.jobs.enqueue = async (name) => {
      queued.push(name);
      return 'q';
    };
    const data = sketch();
    const r = await addImage(api, 'My draft.SKT', data);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      filename: 'My draft.SKT',
      content_type: 'image/x-sketch',
      file_size: data.length,
      width: null,
      height: null,
      exif_data: {},
      file_url: null,
      thumbnail_url: null,
      thumbnails: { '96': null, '200': null, '400': null },
    });
    const [row] = await stored(api);
    expect(row!.file).toMatch(/\/My_draft\.SKT$/);
    expect((await api.lib.read(row!.file, 1e6)).equals(data)).toBe(true);
    expect(queued).toEqual(['processing.generate_thumbnails', 'images.score_image']);

    // once there is a thumbnail, it stands in for the original
    await api.deps.db
      .insertInto('images_outputimage')
      .values({
        id: 'b'.repeat(32),
        kind: 'thumbnail',
        file: `1/outputs/${r.body.id}/t.webp`,
        preset_label: 'thumbnail_400',
        format: 'webp',
        width: 4,
        height: 4,
        file_size: 1,
        quality: null,
        ai_detection_score: null,
        ai_detection_engine: '',
        ai_score_details: '[]',
        quality_metrics: '{}',
        exif_data: '{}',
        created_at: '2026-01-01 00:00:00.000000',
        job_id: null,
        source_id: row!.id,
      })
      .execute();
    const { body } = await api.json<any>({ method: 'GET', url: `/api/v1/images/${r.body.id}/` });
    expect(body.thumbnail_url).toContain('/outputs/bbbbbbbb-');
    expect(body.file_url).toBe(body.thumbnail_url);
  });

  it('goes by the name the file is stored under, and is handed that name and the first bytes', async () => {
    const seen: [string, number][] = [];
    const api = await withSketches({
      matches: (name, head) => {
        seen.push([name, head.length]);
        return true;
      },
    });
    expect((await addImage(api, 'my draft.skt!', sketch())).body.content_type).toBe(
      'image/x-sketch',
    );
    expect((await addImage(api, 'short.sk2', sketch(5))).status).toBe(200);
    expect(seen).toEqual([
      ['my_draft.skt', HEAD_LENGTH],
      ['short.sk2', 5],
    ]);
    // a picture is not of it, whatever it was named before its ending
    expect((await addImage(api, 'draft.skt.png', png())).body.content_type).toBe('image/png');
    expect(seen).toHaveLength(2);
  });

  it('is refused by its first bytes, which must be those of its ending', async () => {
    const api = await withSketches();
    for (const [name, data] of [
      ['a.skt', png()],
      ['a.skt', sketch(400, 'SKT2')],
      ['a.sk2', sketch()],
      ['a.skt', Buffer.alloc(0)],
    ] as const)
      expect((await addImage(api, name, data)).body, name).toEqual({
        index: 0,
        status: 'refused',
        code: 'sketch_mismatch',
      });
    // and one named as a picture is none
    expect((await addImage(api, 'a.png', sketch())).body.code).toBe('unsupported_type');
    expect(await stored(api)).toEqual([]);
  });

  it('has a size limit of its own, above the pictures’ or below it', async () => {
    const above = await withSketches({}, { api: { limits: { maxFileSize: 2000 } } });
    expect((await addImage(above, 'a.skt', sketch(4000))).status).toBe(200);
    expect((await addImage(above, 'b.skt', sketch(4001))).body.code).toBe('file_too_large');
    const big = Buffer.concat([png(), Buffer.alloc(2000)]);
    expect((await addImage(above, 'c.png', big)).body.code).toBe('file_too_large');
    const below = await withSketches({ maxFileSize: 100 });
    expect((await addImage(below, 'a.skt', sketch(101))).body.code).toBe('file_too_large');
    expect((await addImage(below, 'c.png', big)).status).toBe(200);
  });

  it('may be refused by its module, with a code of its own, once its first bytes are read', async () => {
    let why: Error | null = new HttpError(409, 'sketch_refused', 'No sketches.', { pages: 2 });
    const api = await withSketches({
      matches(_name, head) {
        if (why) throw why;
        return head[0] === 83; // S
      },
    });
    expect((await addImage(api, 'a.skt', Buffer.alloc(400))).body).toEqual({
      index: 0,
      status: 'refused',
      code: 'sketch_refused',
    });
    // a picture is not the module's to refuse
    expect((await addImage(api, 'a.png', png())).status).toBe(200);
    // anything else it throws is a failure of this one file
    why = new Error('broken');
    expect((await addImage(api, 'a.skt', sketch())).body.code).toBe('import_failed');
    why = null;
    expect((await addImage(api, 'a.skt', sketch())).status).toBe(200);
  });

  it('is taken from a folder, and found there already when the folder is imported again', async () => {
    // larger than a picture may be: the look for it in the folder must not stop at the pictures' limit
    const api = await withSketches({}, { api: { limits: { maxFileSize: 2000 } } });
    const folder = path.join(api.dir, '..', `sketches-${path.basename(api.dir)}`);
    await writeTemp(folder, 'a.png', png());
    await writeTemp(path.join(folder, 'sub'), 'b.SKT', sketch(3000));
    await writeTemp(folder, 'c.txt', 'x');
    const bring = async () =>
      (
        await api.json<any>({
          method: 'POST',
          url: '/api/v1/images/import-folder/',
          payload: { path: folder },
          main: true,
        })
      ).body;
    expect(await bring()).toMatchObject({
      found: 2,
      imported: 2,
      refused: [],
      skipped: { unsupported: 1 },
    });
    expect(await bring()).toMatchObject({ found: 2, imported: 0, already_present: 2 });
  });

  it('is not shown (415, in the module’s words), not scored, and downloads as it came', async () => {
    let scored = 0;
    const scoring = {
      engineName: 'e',
      score: async () => {
        scored += 1;
        return { score: 1, tests: [] };
      },
    };
    const api = await withSketches({}, { api: { scoring } });
    const data = sketch();
    const { id } = (await addImage(api, 'draft.skt', data)).body;
    const image = `/api/v1/images/${id}/`;
    const shown = await api.json({ method: 'GET', url: `${image}file/` });
    expect(shown).toEqual({
      status: 415,
      body: { code: 'sketch_original', detail: 'A sketch is not shown; download it instead.' },
    });
    const score = await api.json({ method: 'POST', url: `${image}score/` });
    expect(score).toEqual({ status: 400, body: { detail: 'A sketch has no score.' } });
    expect(scored).toBe(0);

    await api.json({ method: 'PATCH', url: image, payload: { filename: 'holiday' } });
    const download = await api.call({ method: 'GET', url: `${image}download/` });
    expect(download.rawPayload.equals(data)).toBe(true);
    expect(download.headers['content-type']).toBe('image/x-sketch');
    // renamed without its ending, it gets it back
    expect(download.headers['content-disposition']).toBe('attachment; filename="holiday.skt"');
  });
});

describe('a file of no known kind', () => {
  it('is taken at no door, and its answers and lists know nothing of it', async () => {
    const api = await plain();
    expect((await addImage(api, 'a.skt', sketch())).body.code).toBe('unsupported_type');
    const folder = path.join(api.dir, '..', `none-${path.basename(api.dir)}`);
    await writeTemp(folder, 'a.skt', sketch());
    const { body } = await api.json<any>({
      method: 'POST',
      url: '/api/v1/images/import-folder/',
      payload: { path: folder },
      main: true,
    });
    expect(body).toMatchObject({ found: 0, skipped: { unsupported: 1 } });
    expect(await stored(api)).toEqual([]);
    // a picture with that ending is a picture: its bytes say so
    const picture = (await addImage(api, 'b.skt', png())).body;
    expect(picture.content_type).toBe('image/png');
    expect(picture).not.toHaveProperty('is_sketch');
    const list = await api.json<any>({ method: 'GET', url: '/api/v1/images/?board=none' });
    expect(list.body.results).toHaveLength(1);
  });
});

describe('a module’s fields and filters of the picture list', () => {
  it('adds its fields after the engine’s, in the list and in one picture', async () => {
    const api = await withSketches();
    const { id } = (await addImage(api, 'a.skt', sketch())).body;
    await addImage(api, 'b.png', png());
    const one = (await api.json<any>({ method: 'GET', url: `/api/v1/images/${id}/` })).body;
    expect(one.is_sketch).toBe(true);
    const { results } = (await api.json<any>({ method: 'GET', url: '/api/v1/images/' })).body;
    expect(Object.keys(results[0]).slice(-2)).toEqual(['created_at', 'is_sketch']);
    // the names a module may not take (`openModules` refuses them) are the contract's
    const { Image, ImageDetail } = contract.components.schemas;
    const named = Object.keys({ ...Image!.properties, ...ImageDetail!.properties });
    expect([...IMAGE_FIELDS].sort()).toEqual(named.sort());
    expect(Object.keys(one).filter((name) => !IMAGE_FIELDS.has(name))).toEqual(['is_sketch']);
    expect(results.map((r: any) => [r.filename, r.is_sketch]).sort()).toEqual([
      ['a.skt', true],
      ['b.png', false],
    ]);
  });

  it('filters by its parameter, beside the engine’s own and within the organization', async () => {
    const api = await withSketches();
    const { db } = api.deps;
    const board = 'a'.repeat(32);
    await insertBoard(db, { id: board, file: '1/boards/a.brd' });
    for (const name of ['one.png', 'two.png', 'three.png'])
      await addImage(api, name, png([name.length, name.charCodeAt(0), 0]));
    await sql`update images_image set board_id = ${board} where filename <> 'three.png'`.execute(
      db,
    );
    // another organization's picture on the same board
    await sql`insert into accounts_organization (id, name, slug, is_active, created_at)
      values (2, 'Other', 'other', 1, '2026-01-01 00:00:00.000000')`.execute(db);
    await sql`update images_image set organization_id = 2 where filename = 'two.png'`.execute(db);
    const names = async (query: string) =>
      (await api.json<any>({ method: 'GET', url: `/api/v1/images/?${query}` })).body.results.map(
        (r: any) => r.filename,
      );
    expect(await names(`board=${board}`)).toEqual(['one.png']);
    expect(await names(`board=${board}&search=three`)).toEqual([]);
    expect(await names('board=none')).toEqual([]);
    // an empty value filters nothing, as the engine's own
    expect((await names('board=')).sort()).toEqual(['one.png', 'three.png']);
  });
});

describe('a module’s rows in the purge', () => {
  const DAY = 24 * 3600 * 1000;
  const ago = (api: TestApi, days: number) =>
    new Date(api.deps.clock.now().getTime() - days * DAY)
      .toISOString()
      .slice(0, 23)
      .replace('T', ' ') + '000';
  const contextOf = (api: TestApi, parts: readonly LibraryPart[] = [sketches()]) =>
    createContext(api.deps, { files: api.lib, probe: headerProbe, parts });
  const id = (c: string) => c.repeat(32);
  const put = (api: TestApi, ...keys: string[]) =>
    Promise.all(keys.map((key) => api.lib.put(key, Buffer.from('x'))));

  it('deletes what is 30 days gone, with its files and what refers to it, and keeps the rest', async () => {
    const api = await withSketches();
    const { db } = api.deps;
    const ctx = contextOf(api);
    await put(api, '1/boards/a.brd', '1/notes/a1', '1/notes/a2', '1/boards/b.brd', '1/notes/b1');
    const notes = ['1/notes/a1', '1/notes/a2'];
    await insertBoard(db, { id: id('a'), file: '1/boards/a.brd', deletedAt: ago(api, 31), notes });
    await insertBoard(db, {
      id: id('b'),
      file: '1/boards/b.brd',
      deletedAt: ago(api, 5),
      notes: ['1/notes/b1'],
    });
    await insertBoard(db, { id: id('c'), file: '1/boards/c.brd' });
    const picture = (await addImage(api, 'on-it.png', png())).body.id as string;
    await sql`update images_image set board_id = ${id('a')}`.execute(db);

    // no picture is due: the module's rows alone name the organization
    expect(await expiredOrganizations(ctx)).toEqual([1]);
    expect(await expiredOrganizations(contextOf(api, []))).toEqual([]);
    expect(await purgeDeleted(ctx, 1)).toEqual({
      organization_id: 1,
      images: 0,
      outputs: 0,
      more: { boards: 1, notes: 2 },
      objects: 3,
      held: 0,
      done: true,
    });
    expect(await boardIds(db)).toEqual([id('b'), id('c')]);
    for (const [key, there] of [
      ['1/boards/a.brd', false],
      ['1/notes/a2', false],
      ['1/boards/b.brd', true],
      ['1/notes/b1', true],
    ] as const)
      expect(await api.lib.exists(key), key).toBe(there);
    // the picture that was on it is only off it
    const row = await sql<{ board_id: null }>`select board_id from images_image`.execute(db);
    expect(row.rows).toEqual([{ board_id: null }]);
    expect((await api.call({ method: 'GET', url: `/api/v1/images/${picture}/` })).statusCode).toBe(
      200,
    );
    expect(await expiredOrganizations(ctx)).toEqual([]);
  });

  it('holds a row while one of its files cannot be deleted, its own or a dependent’s, and tries again', async () => {
    const api = await withSketches();
    const { db } = api.deps;
    const ctx = contextOf(api);
    await put(api, '1/boards/a.brd', '1/notes/a1', '1/boards/b.brd');
    const deletedAt = ago(api, 40);
    await insertBoard(db, {
      id: id('a'),
      file: '1/boards/a.brd',
      deletedAt,
      notes: ['1/notes/a1'],
    });
    await insertBoard(db, { id: id('b'), file: '1/boards/b.brd', deletedAt });
    const remove = ctx.files.delete.bind(ctx.files);
    ctx.files.delete = async (key) => {
      if (key === '1/notes/a1') throw Object.assign(new Error('busy'), { name: 'EBUSY' });
      return remove(key);
    };
    const first = await purgeDeleted(ctx, 1);
    expect(first).toMatchObject({ more: { boards: 1, notes: 0 }, objects: 2, held: 1, done: true });
    expect(await boardIds(db)).toEqual([id('a')]);
    const left = await sql<{ n: number }>`select count(*) as n from sketch_note`.execute(db);
    expect(left.rows).toEqual([{ n: 1 }]);
    ctx.files.delete = remove;
    expect(await purgeDeleted(ctx, 1)).toMatchObject({ more: { boards: 1, notes: 1 }, held: 0 });
    expect(await boardIds(db)).toEqual([]);
  });

  it('touches one organization at a time, and no file outside its folder', async () => {
    const api = await withSketches();
    const { db } = api.deps;
    const ctx = contextOf(api);
    await sql`insert into accounts_organization (id, name, slug, is_active, created_at)
      values (2, 'Other', 'other', 1, '2026-01-01 00:00:00.000000')`.execute(db);
    await put(api, '1/boards/a.brd', '2/boards/b.brd');
    const deletedAt = ago(api, 40);
    await insertBoard(db, { id: id('b'), file: '2/boards/b.brd', deletedAt, org: 2 });
    // a row of organization 1 that names a file of organization 2
    await insertBoard(db, { id: id('a'), file: '2/boards/b.brd', deletedAt });
    expect(await expiredOrganizations(ctx)).toEqual([1, 2]);
    expect(await purgeDeleted(ctx, 1)).toMatchObject({ more: { boards: 1 }, objects: 0 });
    expect(await boardIds(db)).toEqual([id('b')]);
    expect(await api.lib.exists('2/boards/b.brd')).toBe(true);
    expect(api.lines.some((line) => line.includes('outside its prefix'))).toBe(true);
    expect(await purgeDeleted(ctx, 2)).toMatchObject({ more: { boards: 1 }, objects: 1 });
  });

  it('stops before the module’s rows when the time is up; the next run takes them', async () => {
    const api = await withSketches();
    const { db } = api.deps;
    const ctx = contextOf(api);
    const deletedAt = ago(api, 40);
    await addImage(api, 'old.png', png());
    await db.updateTable('images_image').set({ is_deleted: 1, deleted_at: deletedAt }).execute();
    await insertBoard(db, { id: id('a'), file: '1/boards/a.brd', deletedAt });
    let t = 0;
    const slow = await purgeDeleted(ctx, 1, { deadlineMs: 1000, clock: () => (t += 60_000) });
    expect([slow.images, slow.more, slow.done]).toEqual([1, {}, false]);
    expect(await boardIds(db)).toEqual([id('a')]);
    expect(await purgeDeleted(ctx, 1)).toMatchObject({ more: { boards: 1 }, done: true });
  });

  it('its deleted rows come back within their 30 days as pictures do, unless their file is gone', async () => {
    const api = await withSketches();
    const { db } = api.deps;
    await put(api, '1/boards/a.brd', '1/boards/c.brd');
    await insertBoard(db, { id: id('a'), file: '1/boards/a.brd', deletedAt: ago(api, 5) });
    await insertBoard(db, { id: id('b'), file: '1/boards/b.brd', deletedAt: ago(api, 5) });
    await insertBoard(db, { id: id('c'), file: '1/boards/c.brd', deletedAt: ago(api, 31) });
    const args = [db, api.lib, () => {}, api.deps.clock.now(), 'sketch_board'] as const;
    expect(await lostDeleted(...args, 1)).toEqual([id('b')]);
    expect(await undelete(...args, 2, [id('a')])).toEqual([]);
    expect(await undelete(...args, 1, [id('a'), id('b'), id('c')])).toEqual([id('a')]);
    const live = await sql<{ id: string }>`
      select id from sketch_board where is_deleted = 0 and deleted_at is null`.execute(db);
    expect(live.rows).toEqual([{ id: id('a') }]);
  });
});
