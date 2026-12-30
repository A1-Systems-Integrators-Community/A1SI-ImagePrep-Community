// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A folder import: the walk (`folder-scan.ts`), the import of what it found (`folder-import.ts`) and the route, on
// trees made to mislead them.
import { execFileSync } from 'node:child_process';
import type { PathLike } from 'node:fs';
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScanError, scanFolder, type ScanLimits } from '../src/folder-scan.js';
import { MAX_REFUSED_NAMED, type FolderImport } from '../src/folder-import.js';
import { headerProbe } from '../src/index.js';
import {
  HOST,
  LAUNCH_TOKEN,
  MAIN_TOKEN,
  makeLibraryApp,
  png,
  writeTemp,
  type TestApi,
} from './helpers.js';

const locked = vi.hoisted(() => new Set<string>());
const disk = vi.hoisted(() => ({ full: false }));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return {
    ...real,
    // A folder the user may not list, without chmod (which fails on Windows and as root).
    opendir: (dir: PathLike, ...rest: never[]) => {
      if (locked.has(String(dir))) {
        return Promise.reject(Object.assign(new Error('denied'), { code: 'EACCES' }));
      }
      return real.opendir(dir, ...rest);
    },
    statfs: async (folder: string) =>
      disk.full ? { bavail: 0, bsize: 4096 } : real.statfs(folder),
  };
});

const posix = process.platform !== 'win32';
/** A folder link that needs no privilege on Windows. */
const folderLink = (target: string, at: string) => symlink(target, at, 'junction');

let base: string;
let root: string;
let data: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(os.tmpdir(), 'scan-')));
  root = path.join(base, 'picked');
  data = path.join(base, 'data');
  await mkdir(root);
  await mkdir(data);
});
afterEach(async () => {
  locked.clear();
  disk.full = false;
  await rm(base, { recursive: true, force: true });
});

const put = async (relative: string, body = 'x') => {
  const target = path.join(root, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, body);
  return target;
};
const scan = (folder = root, limits?: Partial<ScanLimits>) =>
  scanFolder(folder, { dataDirs: [data], limits });
const relative = (files: string[]) =>
  files.map((file) => path.relative(root, file).split(path.sep).join('/'));
const code = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (error) {
    expect(error).toBeInstanceOf(ScanError);
    return (error as ScanError).code;
  }
  return 'none';
};

describe('scanFolder', () => {
  it('takes the pictures of the whole tree, in name order, a folder before its subfolders', async () => {
    await put('b.PNG');
    await put('a.jpg');
    await put('sub/deeper/d.tiff');
    await put('sub/c.webp');
    await put('zz/e.AVIF');
    await put('aa/f.jfif');
    const found = await scan();
    expect(found.root).toBe(root);
    expect(relative(found.files)).toEqual([
      'a.jpg',
      'b.PNG',
      'aa/f.jfif',
      'sub/c.webp',
      'sub/deeper/d.tiff',
      'zz/e.AVIF',
    ]);
    expect(found.skipped).toEqual({});
  });

  it('takes the kinds of file it is told of too, whatever the case of their ending', async () => {
    await put('a.png');
    await put('b.SKT');
    await put('sub/c.skt');
    await put('d.sk');
    expect((await scan()).skipped).toEqual({ unsupported: 3 });
    const found = await scanFolder(root, { dataDirs: [data], extensions: new Set(['.skt']) });
    expect(relative(found.files)).toEqual(['a.png', 'b.SKT', 'sub/c.skt']);
    expect(found.skipped).toEqual({ unsupported: 1 });
  });

  it('counts other files and leaves hidden files and folders out without counting them', async () => {
    await put('notes.txt');
    await put('song.mp3');
    await put('noextension');
    await put('.hidden.png');
    await put('._b.png');
    await put('.git/c.png');
    await put('ok.png');
    const found = await scan();
    expect(relative(found.files)).toEqual(['ok.png']);
    expect(found.skipped).toEqual({ unsupported: 3 });
  });

  it('follows no link below the folder: not out of it, not back into it, not to nowhere', async () => {
    const outside = path.join(base, 'outside');
    await mkdir(outside);
    await writeFile(path.join(outside, 'secret.png'), 'x');
    await put('ok.png');
    await folderLink(outside, path.join(root, 'out'));
    await folderLink(root, path.join(root, 'cycle'));
    await mkdir(path.join(root, 'sub'));
    await folderLink(root, path.join(root, 'sub', 'up'));
    let links = 3;
    if (posix) {
      await symlink(path.join(outside, 'secret.png'), path.join(root, 'file-link.png'));
      await symlink(path.join(outside, 'gone.png'), path.join(root, 'broken.png'));
      links += 2;
    }
    const found = await scan();
    expect(relative(found.files)).toEqual(['ok.png']);
    expect(found.skipped).toEqual({ symlink: links });
  });

  it.runIf(posix)('takes no pipe, whatever its name says', async () => {
    execFileSync('mkfifo', [path.join(root, 'pipe.png')]);
    const found = await scan();
    expect(found.files).toEqual([]);
    expect(found.skipped).toEqual({ not_regular: 1 });
  });

  it('goes on past a folder that cannot be listed, but not past the picked one', async () => {
    await put('closed/a.png');
    await put('open/b.png');
    locked.add(path.join(root, 'closed'));
    const found = await scan();
    expect(relative(found.files)).toEqual(['open/b.png']);
    expect(found.skipped).toEqual({ unreadable: 1 });
    locked.add(root);
    expect(await code(scan())).toBe('unreadable');
  });

  it('never walks into the data folder, and refuses a folder inside it', async () => {
    await mkdir(path.join(data, 'library'), { recursive: true });
    await writeFile(path.join(data, 'library', 'stored.png'), 'x');
    await writeFile(path.join(base, 'mine.png'), 'x');
    const found = await scan(base);
    expect(found.files).toEqual([path.join(base, 'mine.png')]);
    expect(found.skipped).toEqual({ inside_library: 1 });
    expect(await code(scan(data))).toBe('inside_library');
    expect(await code(scan(path.join(data, 'library')))).toBe('inside_library');
  });

  it('follows a link only when it is the folder picked, and answers with where it leads', async () => {
    await put('a.png');
    const alias = path.join(base, 'alias');
    await folderLink(root, alias);
    const found = await scan(alias);
    expect(found.root).toBe(root);
    expect(found.files).toEqual([path.join(root, 'a.png')]);
  });

  it.each([
    ['', 'invalid_path'],
    ['relative/folder', 'invalid_path'],
    ['/a/../b', 'invalid_path'],
    ['/a\0b', 'invalid_path'],
    ['//?/C:/x', 'invalid_path'],
  ])('refuses the folder %j', async (folder, expected) => {
    expect(await code(scan(folder))).toBe(expected);
  });

  it('refuses a missing folder, and a file as not_a_folder', async () => {
    expect(await code(scan(path.join(base, 'gone')))).toBe('not_found');
    expect(await code(scan(await put('a.png')))).toBe('not_a_folder');
    // a path through a file: POSIX says `ENOTDIR`, Windows `ENOENT`
    expect(await code(scan(path.join(root, 'a.png', 'x')))).toBe(
      posix ? 'unreadable' : 'not_found',
    );
  });

  it('leaves system folders and macOS packages out, and counts them', async () => {
    await put('Photos Library.photoslibrary/originals/a.png');
    await put('Old.APP/icon.png');
    await put('$RECYCLE.BIN/deleted.png');
    await put('System Volume Information/x.png');
    await put('__MACOSX/y.png');
    await put('trip.app.jpg');
    const found = await scan();
    expect(relative(found.files)).toEqual(['trip.app.jpg']);
    expect(found.skipped).toEqual({ package: 2, system_folder: 3 });
  });

  it('never follows a link into the data folder', async () => {
    await writeFile(path.join(data, 'stored.png'), 'x');
    await folderLink(data, path.join(root, 'library'));
    const found = await scan();
    expect(found.files).toEqual([]);
    expect(found.skipped).toEqual({ symlink: 1 });
  });

  it('ends where it is once nobody waits', async () => {
    await put('a.png');
    await put('sub/b.png');
    let asked = 0;
    const found = await scanFolder(root, { dataDirs: [data], gone: () => asked++ > 0 });
    expect(relative(found.files)).toEqual(['a.png']);
  });

  it('refuses a folder past a limit on files or entries whole, as folder_too_large', async () => {
    await put('a.png');
    await put('b.png');
    await put('c.txt');
    expect((await scan(root, { files: 2, entries: 3 })).files).toHaveLength(2);
    expect(await code(scan(root, { files: 1 }))).toBe('folder_too_large');
    expect(await code(scan(root, { entries: 2 }))).toBe('folder_too_large');
  });

  it('counts the folders below the depth limit and leaves them', async () => {
    await put('one/a.png');
    await put('one/two/b.png');
    const found = await scan(root, { depth: 1 });
    expect(relative(found.files)).toEqual(['one/a.png']);
    expect(found.skipped).toEqual({ too_deep: 1 });
  });
});

describe('POST /images/import-folder/', () => {
  const URL = '/api/v1/images/import-folder/';
  let api: TestApi;
  let picked: string;
  /** Holds the parse of every file until released. */
  let gate: Promise<void>;
  let parsing: () => void;

  beforeEach(async () => {
    gate = Promise.resolve();
    parsing = () => {};
    api = await makeLibraryApp({
      api: {
        probe: {
          ...headerProbe,
          parse: async (data, limits) => {
            parsing();
            await gate;
            return headerProbe.parse(data, limits);
          },
        },
      },
    });
    picked = await realpath(root);
  });
  afterEach(async () => {
    await api.close();
  });

  const post = (payload: unknown, main = true) =>
    api.json<FolderImport & { code?: string; path?: string[]; folder_id?: string[] }>({
      method: 'POST',
      url: URL,
      payload: payload as never,
      main,
    });
  const rows = () =>
    api.deps.db.selectFrom('images_image').select(['filename', 'folder_id']).execute();

  it('is for the main process only', async () => {
    expect((await post({ path: picked }, false)).status).toBe(403);
    const unsigned = await api.call({
      method: 'POST',
      url: URL,
      payload: { path: picked },
      main: true,
      session: false,
    });
    expect([401, 403]).toContain(unsigned.statusCode);
  });

  it('imports the tree into the folder asked for and answers counts; the log holds no name', async () => {
    await writeTemp(path.join(picked, 'Holiday'), 'beach.png', png());
    await writeTemp(path.join(picked, 'Holiday'), 'same.png', png());
    await writeTemp(picked, 'broken.png', 'not a picture');
    await writeTemp(picked, 'notes.txt', 'x');
    const into = await api.json<{ id: string }>({
      method: 'POST',
      url: '/api/v1/folders/',
      payload: { name: 'Target' },
    });
    const { status, body } = await post({ path: picked, folder_id: into.body.id });
    expect(status).toBe(200);
    expect(body).toEqual({
      found: 3,
      imported: 1,
      duplicates: 0,
      // the two pictures are the same: the second is in the folder by the time it is reached
      already_present: 1,
      refused: [{ name: 'broken.png', code: 'unsupported_type' }],
      refused_total: 1,
      skipped: { unsupported: 1 },
      stopped: null,
    });
    expect((await rows()).map((r) => r.folder_id !== null)).toEqual([true]);
    expect(JSON.stringify(body)).not.toContain(picked);
    const logged = api.lines.join('\n');
    expect(logged).toContain('"event":"import_folder","found":3,"imported":1');
    for (const name of ['beach', 'broken', 'Holiday', picked]) expect(logged).not.toContain(name);
  });

  it('keeps names as they are, a folder ending in a space too', async () => {
    const spaced = path.join(picked, posix ? 'Trip ' : 'Trip 1');
    await writeTemp(spaced, 'a.png', png());
    const { body } = await post({ path: spaced });
    expect([body.imported, body.refused]).toEqual([1, []]);
  });

  it('counts a file that fails for a reason of its own as import_failed and goes on', async () => {
    await writeTemp(picked, 'a.png', png());
    await writeTemp(picked, 'b.png', png([1, 2, 3]));
    const put = vi.spyOn(api.lib, 'put').mockRejectedValueOnce(new TypeError('boom /secret'));
    const { body } = await post({ path: picked });
    expect(body).toMatchObject({
      imported: 1,
      refused: [{ name: 'a.png', code: 'import_failed' }],
      stopped: null,
    });
    expect(api.lines).toContain('Import of one file failed: TypeError');
    put.mockRestore();
  });

  it('refuses a file whose folder is swapped for a link after the walk', async () => {
    await writeTemp(path.join(picked, 'sub'), 'a.png', png());
    const elsewhere = path.join(base, 'elsewhere');
    await writeTemp(elsewhere, 'b.png', png([9, 9, 9]));
    await writeTemp(picked, 'first.png', png([5, 5, 5]));
    // The walk is done when the first file is parsed; then `sub` becomes a link out of the folder.
    let release: () => void = () => {};
    gate = new Promise((resolve) => (release = resolve));
    parsing = () => {
      parsing = () => {};
      void rename(path.join(picked, 'sub'), path.join(base, 'moved'))
        .then(() => writeTemp(elsewhere, 'a.png', png([8, 8, 8])))
        .then(() => folderLink(elsewhere, path.join(picked, 'sub')))
        .then(release);
    };
    const { body } = await post({ path: picked });
    expect(body).toMatchObject({ imported: 1, refused: [{ name: 'a.png', code: 'changed' }] });
    expect((await rows()).map((r) => r.filename)).toEqual(['first.png']);
  });

  it('stops at a full disk and names only so many refused files', async () => {
    await writeTemp(picked, 'a.png', png());
    await writeTemp(picked, 'b.png', png([1, 2, 3]));
    disk.full = true;
    const full = await post({ path: picked });
    expect(full.body).toMatchObject({
      found: 2,
      imported: 0,
      refused: [{ name: 'a.png', code: 'insufficient_space' }],
      refused_total: 1,
      stopped: 'insufficient_space',
    });
    disk.full = false;
    for (let i = 0; i < MAX_REFUSED_NAMED + 5; i += 1) {
      await writeTemp(path.join(picked, 'bad'), `x${i}.png`, 'no');
    }
    const many = await post({ path: path.join(picked, 'bad') });
    expect(many.body.refused_total).toBe(MAX_REFUSED_NAMED + 5);
    expect(many.body.refused).toHaveLength(MAX_REFUSED_NAMED);
  });

  it('stops when the caller goes away', async () => {
    for (const [i, name] of ['a.png', 'b.png', 'c.png'].entries()) {
      await writeTemp(picked, name, png([i, i, i]));
    }
    let release: () => void = () => {};
    gate = new Promise((resolve) => (release = resolve));
    const reached = new Promise<void>((resolve) => (parsing = resolve));
    await api.app.listen({ port: 0, host: '127.0.0.1' });
    let closed: Promise<unknown> = Promise.resolve();
    api.app.server.once('connection', (socket) => {
      closed = new Promise((resolve) => socket.once('close', resolve));
    });
    const request = http.request({
      port: (api.app.server.address() as AddressInfo).port,
      host: '127.0.0.1',
      method: 'POST',
      path: URL,
      headers: {
        ...api.headers,
        host: HOST,
        'content-type': 'application/json',
        'x-imageprep-launch-token': LAUNCH_TOKEN,
        'x-imageprep-main-token': MAIN_TOKEN,
      },
    });
    request.on('error', () => {});
    request.end(JSON.stringify({ path: picked }));
    await reached;
    request.destroy();
    await closed;
    release();
    await vi.waitFor(() => expect(api.lines.join('\n')).toContain('"stopped":"cancelled"'));
    expect(await rows()).toHaveLength(1);
  });

  it('words the refusals, and takes only this organization’s folder and tags', async () => {
    const missing = await post({ path: path.join(picked, 'gone') });
    expect([missing.status, missing.body.code]).toEqual([404, 'not_found']);
    const relativePath = await post({ path: 'somewhere' });
    expect([relativePath.status, relativePath.body.code]).toEqual([400, 'invalid_path']);
    for (const bad of [{}, { path: null }, { path: 5.5 }, { path: ['x'] }, { path: ' ' }]) {
      expect((await post(bad)).status).toBe(400);
    }
    expect((await post({ path: 'x'.repeat(5000) })).body.path).toHaveLength(1);
    expect((await post({ path: picked, folder_id: 'nope' })).body.folder_id).toHaveLength(1);
    expect(api.lines.join('\n')).toContain('"event":"import_folder","code":"not_found"');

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
      .insertInto('images_tag')
      .values({ id: 77, organization_id: 2, name: 'theirs', color: '#000000' })
      .execute();
    const foreign = await post({ path: picked, tag_ids: [77] });
    expect([foreign.status, foreign.body.code]).toEqual([404, 'tag_not_found']);
    const folder = await post({
      path: picked,
      folder_id: '00000000-0000-4000-8000-000000000000',
    });
    expect([folder.status, folder.body.code]).toEqual([404, 'folder_not_found']);
  });
});
