// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The main token and `POST /images/import/`.
import { mkdir, mkdtemp, open, rm, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extension } from '../src/import-paths.js';
import { hashSource, readAll } from '../src/ingest.js';
import { MAIN_TOKEN, makeLibraryApp, png, writeTemp, type TestApi } from './helpers.js';

// The path import alone calls `hashSource` through the module: how often it reads a whole file to compare it
const hashed = vi.hoisted(() => ({ times: 0 }));
vi.mock('../src/ingest.js', async (original) => {
  const real = await original<typeof import('../src/ingest.js')>();
  return {
    ...real,
    hashSource: (source: Parameters<typeof real.hashSource>[0]) => {
      hashed.times += 1;
      return real.hashSource(source);
    },
  };
});

const URL = '/api/v1/images/import/';
let api: TestApi;
let src: string;

beforeEach(async () => {
  api = await makeLibraryApp();
  src = path.join(api.dir, '..', `src-${path.basename(api.dir)}`);
});
afterEach(async () => {
  await api.close();
});

const post = (
  paths: unknown[],
  extra: Record<string, unknown> = {},
  main: boolean | string = true,
) =>
  api.json<{ results: Record<string, unknown>[] }>({
    method: 'POST',
    url: URL,
    payload: { paths, ...extra },
    main,
  });

async function refused(file: string): Promise<string> {
  const { body } = await post([file]);
  const result = body.results[0]!;
  expect(result.status).toBe('refused');
  expect(Object.keys(result).sort()).toEqual(['code', 'index', 'status']);
  return result.code as string;
}

describe('the main token', () => {
  const routes = [
    URL,
    '/api/v1/images/import-folder/',
    '/api/v1/library/export/',
    '/api/v1/library/import/',
  ];

  it('refuses the renderer on every route that takes a path, whatever else is wrong', async () => {
    for (const url of routes) {
      for (const payload of [{ paths: ['/x'], path: '/x' }, {}, 'junk']) {
        const r = await api.call({ method: 'POST', url, payload: payload as never });
        expect(r.statusCode).toBe(403);
      }
    }
  });

  it('refuses the wrong main token and the launch token in its place', async () => {
    expect((await post(['/x'], {}, 'W'.repeat(43))).status).toBe(403);
    expect((await post(['/x'], {}, 'L'.repeat(43))).status).toBe(403);
  });

  it('needs a session too', async () => {
    const r = await api.call({
      method: 'POST',
      url: URL,
      payload: { paths: ['/x'] },
      main: true,
      session: false,
    });
    expect([401, 403]).toContain(r.statusCode);
    expect(MAIN_TOKEN.length).toBeGreaterThan(30);
  });
});

describe('importing paths', () => {
  it('brings files in like an upload, and logs only the extension', async () => {
    const first = await writeTemp(src, 'Holiday photo.png', png());
    const second = await writeTemp(src, 'b.png', png([1, 2, 3]));
    const { status, body } = await post([first, second]);
    expect(status).toBe(200);
    expect(body.results.map((r) => r.status)).toEqual(['ok', 'ok']);
    expect(body.results.map((r) => r.index)).toEqual([0, 1]);
    const row = await api.deps.db.selectFrom('images_image').selectAll().executeTakeFirstOrThrow();
    expect(row).toMatchObject({
      organization_id: 1,
      width: 40,
      height: 30,
      content_type: 'image/png',
    });
    expect(row.content_hash).toHaveLength(64);
    expect(await api.lib.read(row.file, 1 << 20)).toEqual(png());
    const text = JSON.stringify(body) + api.lines.join('\n');
    expect(text).not.toContain('Holiday');
    expect(text).not.toContain(src);
    const events = api.lines.filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
    expect(events.map((e) => [e.event, e.ext, e.status])).toEqual([
      ['import_path', 'png', 'ok'],
      ['import_path', 'png', 'ok'],
    ]);
  });

  it('a picture that is also something else is offered under its picture’s extension', async () => {
    const file = await writeTemp(src, 'holiday.jpg.hta', png());
    const { body } = await post([file]);
    expect(body.results[0]!.status).toBe('ok');
    const id = body.results[0]!.id as string;
    for (const route of [`/api/v1/images/${id}/file/`, `/api/v1/images/${id}/download/`]) {
      const r = await api.call({ method: 'GET', url: route });
      expect(r.statusCode).toBe(200);
      expect(r.headers['content-disposition']).toMatch(/filename="holiday\.jpg\.hta\.png"$/);
    }
  });

  it('marks a copy of a picture in another folder a duplicate', async () => {
    const one = await writeTemp(src, 'a.png', png());
    const two = await writeTemp(src, 'b.png', png());
    await post([one]);
    const folder = (
      await api.json<{ id: string }>({
        method: 'POST',
        url: '/api/v1/folders/',
        payload: { name: 'Elsewhere' },
      })
    ).body.id;
    const { body } = await post([two], { folder_id: folder });
    expect(body.results.map((r) => r.duplicate)).toEqual([true]);
    const row = await api.deps.db
      .selectFrom('images_image')
      .select('filename')
      .where('filename', 'like', '%Duplicate%')
      .executeTakeFirst();
    expect(row?.filename).toBe('b (Duplicate).png');
  });

  it('takes a folder and tags of this organization only', async () => {
    const folder = (
      await api.json<{ id: string }>({
        method: 'POST',
        url: '/api/v1/folders/',
        payload: { name: 'F' },
      })
    ).body.id;
    const tag = (
      await api.json<{ id: number }>({
        method: 'POST',
        url: '/api/v1/tags/',
        payload: { name: 't' },
      })
    ).body.id;
    const one = await writeTemp(src, 'a.png', png());
    const { body } = await post([one], { folder_id: folder, tag_ids: [tag] });
    const id = (body.results[0]!.id as string).replaceAll('-', '');
    const image = await api.deps.db
      .selectFrom('images_image')
      .select('folder_id')
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    expect(image.folder_id).toBe(folder.replaceAll('-', ''));
    expect(
      await api.deps.db
        .selectFrom('images_image_tags')
        .select('tag_id')
        .where('image_id', '=', id)
        .execute(),
    ).toEqual([{ tag_id: tag }]);
    // another organization's folder and tag are not found
    await api.deps.db
      .insertInto('accounts_organization')
      .values({
        name: 'Other',
        slug: 'other',
        is_active: 1,
        created_at: '2026-01-01 00:00:00.000000',
      })
      .execute();
    await api.deps.db
      .insertInto('images_folder')
      .values({
        id: 'f'.repeat(32),
        name: 'x',
        created_at: '2026-01-01 00:00:00.000000',
        updated_at: '2026-01-01 00:00:00.000000',
        created_by_id: null,
        organization_id: 2,
        parent_id: null,
      })
      .execute();
    await api.deps.db
      .insertInto('images_tag')
      .values({ name: 'o', color: '#000000', organization_id: 2 })
      .execute();
    const foreignTag = (
      await api.deps.db
        .selectFrom('images_tag')
        .select('id')
        .where('organization_id', '=', 2)
        .executeTakeFirstOrThrow()
    ).id;
    const f = await post([one], { folder_id: 'f'.repeat(32) });
    expect([f.status, f.body]).toEqual([
      404,
      expect.objectContaining({ code: 'folder_not_found' }),
    ]);
    const t = await post([one], { tag_ids: [foreignTag] });
    expect([t.status, t.body]).toEqual([404, expect.objectContaining({ code: 'tag_not_found' })]);
  });

  it.each([
    {},
    { paths: [] },
    { paths: 'x' },
    { paths: [''] },
    { paths: ['/a'.repeat(1)].concat(Array(10_000).fill('/a')) },
  ])('a bad body is a 400: %j', async (body) => {
    const r = await api.call({ method: 'POST', url: URL, payload: body as never, main: true });
    expect(r.statusCode).toBe(400);
  });

  it('reads a file to compare it only when a picture of its size is in the folder', async () => {
    const small = await writeTemp(src, 'small.png', png([1, 2, 3], 20, 20));
    const large = await writeTemp(
      src,
      'large.png',
      Buffer.concat([png([1, 2, 3], 20, 20), Buffer.alloc(7)]),
    );
    hashed.times = 0;
    await post([small]);
    await post([large]);
    expect(hashed.times).toBe(0);
    const again = await post([small]);
    expect([hashed.times, again.body.results[0]!.status]).toEqual([1, 'present']);
  });

  it('refuses what is not a regular file', async () => {
    const target = await writeTemp(src, 'real.png', png());
    const link = path.join(src, 'link.png');
    await symlink(target, link);
    expect(await refused(src)).toBe('directory');
    expect(await refused(link)).toBe('symlink');
    expect(await refused(path.join(src, 'missing.png'))).toBe('not_found');
    if (process.platform !== 'win32') {
      const fifo = path.join(src, 'pipe.png');
      execFileSync('mkfifo', [fifo]);
      expect(await refused(fifo)).toBe('not_regular');
    }
    expect(await api.deps.db.selectFrom('images_image').select('id').execute()).toEqual([]);
  });

  it.each(['relative.png', '/tmp/../etc/passwd', '/a\0b'])(
    'a path must be absolute and plain: %j',
    async (p) => {
      expect(await refused(p)).toBe('invalid_path');
    },
  );

  it("refuses the app's own files", async () => {
    await mkdir(path.join(api.dir, 'library'), { recursive: true });
    const inside = await writeTemp(path.join(api.dir, 'library'), 'x.png', png());
    expect(await refused(inside)).toBe('inside_library');
  });

  it.each([
    ['a.txt', Buffer.from('hello world, not an image'), 'unsupported_type'],
    [
      'a.png',
      Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.alloc(40),
      ]),
      'invalid_image',
    ],
    ['!!!.', png(), 'invalid_filename'],
  ])('refuses %s with %s', async (name, body, code) => {
    expect(await refused(await writeTemp(src, name, body))).toBe(code);
  });

  it('applies the upload limits', async () => {
    await api.close();
    api = await makeLibraryApp({ api: { limits: { maxFileSize: 100, maxDimension: 20 } } });
    const big = await writeTemp(src, 'a.png', png([0, 0, 0], 8, 8));
    await writeFile(big, Buffer.concat([png([0, 0, 0], 8, 8), Buffer.alloc(200)]));
    expect(await refused(big)).toBe('file_too_large');
    const wide = await writeTemp(src, 'w.png', png([0, 0, 0], 40, 30));
    await api.close();
    api = await makeLibraryApp({ api: { limits: { maxDimension: 20 } } });
    expect(await refused(wide)).toBe('dimension_too_large');
  });

  it('names an extension for the logs without the name', () => {
    expect(extension('a.JPG')).toBe('jpg');
    expect(extension('a.j!g')).toBe('');
    expect(extension('noext')).toBe('');
    expect(extension('a.' + 'x'.repeat(20))).toBe('xxxxxxxx');
  });
});

describe('a file that is not the one that was measured', () => {
  // The path gate measures the size, the read comes later: more or fewer bytes then are a `changed` file.
  it.each([
    ['grew', 4],
    ['shrank', 12],
  ])('is refused as changed when it %s between the check and the read', async (_what, size) => {
    const file = path.join(api.dir, '..', `grown-${path.basename(api.dir)}`);
    await writeFile(file, '12345678');
    const handle = await open(file, 'r');
    try {
      await expect(readAll({ handle, size })).rejects.toMatchObject({ code: 'changed' });
      await expect(hashSource({ handle, size })).rejects.toMatchObject({ code: 'changed' });
      await expect(readAll({ handle, size: 8 })).resolves.toEqual(Buffer.from('12345678'));
    } finally {
      await handle.close();
    }
  });
});

describe('beside the folder that all profiles share', () => {
  type Folder = { results: { code: string }[]; imported: number; skipped: object; code: string };
  it('imports nothing of it, by path or with a folder it is in, and exports nothing into it', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'imageprep-shared-'));
    const own = path.join(home, 'alone');
    await mkdir(own);
    const picture = await writeTemp(path.join(`${own}-shared`, 'sub'), 'a.png', png());
    await writeTemp(home, 'mine.png', png([1, 2, 3]));
    const app = await makeLibraryApp({ dir: own });
    try {
      const post = async (route: string, payload: Record<string, unknown>) =>
        (
          await app.json<Folder>({
            method: 'POST',
            url: `/api/v1/${route}`,
            payload,
            main: true,
          })
        ).body;
      const { results } = await post('images/import/', { paths: [picture] });
      expect(results[0]!.code).toBe('inside_library');
      const { imported, skipped } = await post('images/import-folder/', { path: home });
      expect([imported, skipped]).toEqual([1, { inside_library: 2 }]);
      const target = path.join(`${own}-shared`, 'out.imageprep');
      expect((await post('library/export/', { path: target })).code).toBe('inside_library');
    } finally {
      await app.close();
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe('beside another profile', () => {
  it('imports nothing of the app’s own folder, and exports nothing into it', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'imageprep-profiles-'));
    const own = path.join(home, 'profiles', 'p-0123456789abcdef');
    const theirs = path.join(home, 'data', 'library');
    await mkdir(own, { recursive: true });
    await mkdir(theirs, { recursive: true });
    const app = await makeLibraryApp({ dir: own });
    try {
      const picture = await writeTemp(theirs, 'theirs.png', png());
      const post = async (route: string, payload: Record<string, unknown>) =>
        (
          await app.call({
            method: 'POST',
            url: `/api/v1/${route}`,
            payload,
            headers: { 'x-imageprep-main-token': MAIN_TOKEN },
          })
        ).json();
      expect((await post('images/import/', { paths: [picture] })).results[0].code).toBe(
        'inside_library',
      );
      expect((await post('images/import-folder/', { path: theirs })).code).toBe('inside_library');
      const target = path.join(home, 'data', 'out.imageprep');
      expect((await post('library/export/', { path: target })).code).toBe('inside_library');
    } finally {
      await app.close();
      await rm(home, { recursive: true, force: true });
    }
  });
});
