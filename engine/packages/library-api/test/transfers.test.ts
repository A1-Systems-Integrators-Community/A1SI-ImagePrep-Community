// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Progress and Cancel of the imports and exports, and what a rerun after a Cancel does. Cancel is sent from
// inside the work (the probe that reads a file, the store that opens one, the zip that writes a table), so every test
// stops at a known place: nothing waits on a clock.
import { request as httpRequest } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZipWriter } from '@imageprep/storage';
import { sql } from 'kysely';
import { importFolder } from '../src/folder-import.js';
import type { LibraryContext } from '../src/format.js';
import { headerProbe, type UploadProbe } from '../src/probe.js';
import { createTransfers, type TransferStatus } from '../src/transfers.js';
import {
  HOST,
  LAUNCH_TOKEN,
  MAIN_TOKEN,
  makeLibraryApp,
  png,
  writeTemp,
  type TestApi,
} from './helpers.js';

const TRANSFERS = '/api/v1/library/transfers/';
const PATHS = '/api/v1/images/import/';
const FOLDER = '/api/v1/images/import-folder/';
const EXPORT = '/api/v1/library/export/';
const IMPORT = '/api/v1/library/import/';
const ID = '11111111-2222-4333-8444-555555555555';
const OTHER_ID = '99999999-2222-4333-8444-555555555555';

/** Runs before each file the path, folder and bundle imports read. */
let onRead: (() => Promise<void>) | null = null;
const probe: UploadProbe = {
  async parse(data, limits) {
    await onRead?.();
    return headerProbe.parse(data, limits);
  },
  headerSize: (data, limits) => headerProbe.headerSize(data, limits),
};

let transfers = createTransfers();
let api: TestApi;
let out: string;
const opened: TestApi[] = [];

async function app(): Promise<TestApi> {
  const made = await makeLibraryApp({ api: { probe, transfers } });
  opened.push(made);
  return made;
}

beforeEach(async () => {
  onRead = null;
  transfers = createTransfers();
  api = await app();
  out = path.join(api.dir, '..', `out-${path.basename(api.dir)}`);
  await mkdir(out, { recursive: true });
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const one of opened.splice(0)) await one.close();
});

/** What the shell's main process asks: the main token, and no session. */
const asMain = { main: true, session: false } as const;

const status = async (a: TestApi = api, id = ID) =>
  (await a.json<TransferStatus>({ method: 'GET', url: `${TRANSFERS}${id}/`, ...asMain })).body;

const cancel = (a: TestApi = api, id = ID) =>
  a.call({ method: 'POST', url: `${TRANSFERS}${id}/cancel/`, ...asMain });

const post = <T = Record<string, unknown>>(url: string, payload: object, a: TestApi = api) =>
  a.json<T>({ method: 'POST', url, payload, main: true });

const named = { transfer: { id: ID } };

const pictures = async (count: number, folder = path.join(out, 'in')): Promise<string[]> => {
  const files = [];
  for (let i = 0; i < count; i += 1) {
    files.push(await writeTemp(folder, `p${i}.png`, png([i, 100, 100])));
  }
  return files;
};

const count = async (a: TestApi, table: 'images_image' | 'batches_batchimage') =>
  (await a.deps.db.selectFrom(table).select('id').execute()).length;

const names = async (a: TestApi = api) =>
  (await a.deps.db.selectFrom('images_image').select('filename').orderBy('filename').execute()).map(
    (row) => row.filename,
  );

/** Every row has its file, every file its row, and no scratch file is left. */
async function consistent(a: TestApi): Promise<void> {
  const images = await a.deps.db.selectFrom('images_image').select('file').execute();
  const outputs = await a.deps.db.selectFrom('images_outputimage').select('file').execute();
  const stored = await readdir(a.lib.root, { recursive: true, withFileTypes: true });
  expect(
    stored
      .filter((entry) => entry.isFile())
      .map((entry) =>
        path.relative(a.lib.root, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'),
      )
      .sort(),
  ).toEqual([...images, ...outputs].map((row) => row.file).sort());
  // spooled bundle entries (`bundle-*`) included
  expect(await readdir(path.join(a.dir, 'tmp'))).toEqual([]);
}

/** On the `at`th file read, records what the page would be told, then presses Cancel. */
function cancelAtRead(at: number, a: TestApi = api): TransferStatus[] {
  const seen: TransferStatus[] = [];
  let read = 0;
  onRead = async () => {
    read += 1;
    if (read !== at) return;
    seen.push(await status(a));
    expect((await cancel(a)).statusCode).toBe(204);
    seen.push(await status(a));
  };
  return seen;
}

describe('the registry', () => {
  it('answers for the operation of that id alone, and only while it runs', () => {
    const registry = createTransfers();
    const one = registry.begin({ id: 'a' });
    expect(registry.status('a')).toEqual({ done: 0, total: null, cancelling: false });
    expect(registry.status('b')).toBeNull();
    registry.cancel('b');
    expect(one.cancelled()).toBe(false);
    one.end();
    expect(registry.status('a')).toBeNull();
  });

  it('never shows more done than there are, and counts what was found while there is no total', () => {
    const registry = createTransfers();
    const one = registry.begin({ id: 'a' });
    one.report(7, null);
    expect(registry.status('a')).toMatchObject({ done: 7, total: null });
    one.report(2, 2);
    one.step();
    expect(registry.status('a')).toMatchObject({ done: 2, total: 2 });
  });

  it('keeps a Cancel that arrives first, or between parts, and gives it to no other operation', () => {
    const registry = createTransfers();
    registry.cancel('early');
    expect(registry.begin({ id: 'early' }).cancelled()).toBe(true);
    expect(registry.begin({ id: 'next' }).cancelled()).toBe(false);
    expect(registry.begin({}).cancelled()).toBe(false);

    registry.begin({ id: 'done' }).end();
    registry.cancel('done');
    expect(registry.begin({ id: 'done' }).cancelled()).toBe(true);
    expect(registry.begin({ id: 'after' }).cancelled()).toBe(false);
  });

  it('keeps a bounded number of them, the newest', () => {
    const registry = createTransfers();
    registry.cancel('a');
    for (let i = 0; i < 63; i += 1) registry.cancel(`x${i}`);
    expect(registry.begin({ id: 'a' }).cancelled()).toBe(true);
    registry.cancel('one more');
    expect(registry.begin({ id: 'a' }).cancelled()).toBe(false);
    expect(registry.begin({ id: 'x0' }).cancelled()).toBe(true);
  });

  it('stops everything when the engine closes, and resolves once each has cleaned up', async () => {
    const registry = createTransfers();
    await registry.stop();
    const late = registry.begin({});
    expect(late.cancelled()).toBe(true);
    let resolved = false;
    const stopped = registry.stop().then(() => (resolved = true));
    await new Promise((resolve) => setImmediate(resolve));
    expect(resolved).toBe(false);
    late.end();
    await stopped;
    expect(resolved).toBe(true);
  });

  it('counts a caller that has gone as a Cancel', () => {
    let gone = false;
    const one = createTransfers().begin({ gone: () => gone });
    expect(one.cancelled()).toBe(false);
    gone = true;
    expect(one.cancelled()).toBe(true);
  });
});

describe('the progress and cancel routes', () => {
  it.each([
    ['GET', `${TRANSFERS}${ID}/`],
    ['POST', `${TRANSFERS}${ID}/cancel/`],
  ] as const)('%s %s is the main process’s alone', async (method, url) => {
    // the launch token alone, and a signed-in page, and a wrong main token
    for (const who of [
      { session: false },
      { session: true },
      { session: false, main: 'x'.repeat(43) },
    ]) {
      expect((await api.call({ method, url, ...who })).statusCode).toBe(403);
    }
    const untouched = transfers.begin({ id: ID });
    expect(untouched.cancelled()).toBe(false);
    untouched.end();
  });

  it('answer by the main token alone: no session, as after a lock', async () => {
    const one = transfers.begin({ id: ID });
    one.report(1, 3);
    expect(await status()).toEqual({ done: 1, total: 3, cancelling: false });
    expect((await cancel()).statusCode).toBe(204);
    expect(await status()).toEqual({ done: 1, total: 3, cancelling: true });
    one.end();
  });

  it('answer 404 for what is not running or not an id, and take a Cancel that comes first', async () => {
    expect(
      (await api.call({ method: 'GET', url: `${TRANSFERS}${ID}/`, ...asMain })).statusCode,
    ).toBe(404);
    expect((await cancel(api, 'not-an-id')).statusCode).toBe(404);
    expect((await cancel()).statusCode).toBe(204);
    const answer = await post(PATHS, { paths: await pictures(2), ...named });
    expect(answer.body).toEqual({ results: [], stopped: 'cancelled' });
    expect(await count(api, 'images_image')).toBe(0);
  });

  it('a late Cancel does nothing to the next operation', async () => {
    const paths = await pictures(2);
    await post(PATHS, { paths: [paths[0]!], ...named });
    expect((await cancel()).statusCode).toBe(204);
    const next = await post(PATHS, { paths: [paths[1]!], transfer: { id: OTHER_ID } });
    expect(next.body).toMatchObject({ stopped: null, results: [{ status: 'ok' }] });
  });

  it.each([PATHS, FOLDER, EXPORT, IMPORT])(
    '%s refuses a transfer that names nothing',
    async (url) => {
      for (const transfer of ['x', {}, { id: 'x' }, null]) {
        const body = url === PATHS ? { paths: ['/nowhere/a.png'] } : { path: '/nowhere' };
        const answer = await post(url, { ...body, transfer });
        expect(answer).toMatchObject({ status: 400, body: { transfer: expect.any(Array) } });
      }
    },
  );
});

describe('importing by path', () => {
  it('tells how far it has got and keeps what it had when cancelled', async () => {
    const paths = await pictures(5);
    const seen = cancelAtRead(3);
    const answer = await post<{ results: { status: string }[]; stopped: string }>(PATHS, {
      paths,
      ...named,
    });
    expect(seen).toEqual([
      { done: 2, total: 5, cancelling: false },
      { done: 2, total: 5, cancelling: true },
    ]);
    // the file in hand is finished; the two after it are not touched, and are not refusals
    expect(answer.body.stopped).toBe('cancelled');
    expect(answer.body.results.map((r) => r.status)).toEqual(['ok', 'ok', 'ok']);
    expect(await count(api, 'images_image')).toBe(3);
    await consistent(api);
  });

  it('takes more than 500 in one request, up to 10,000, and a Cancel stops all the rest', async () => {
    const [one] = await pictures(1);
    const paths = [one!, ...Array.from({ length: 1199 }, (_, i) => path.join(out, `no-${i}.png`))];
    const seen = cancelAtRead(1);
    const answer = await post<{ results: unknown[]; stopped: string }>(PATHS, { paths, ...named });
    expect(seen[0]).toEqual({ done: 0, total: 1200, cancelling: false });
    expect(answer.body.results).toHaveLength(1);
    expect(answer.body.stopped).toBe('cancelled');

    const most = await post(PATHS, { paths: Array(10_001).fill(one) });
    expect(most).toMatchObject({
      status: 400,
      body: { paths: ['Ensure this field has no more than 10000 elements.'] },
    });
  });

  it('takes a body past the size of other JSON, from the main process alone', async () => {
    // 1,000 paths of 3,000 characters: about 3 MB
    const paths = Array.from({ length: 1000 }, (_, i) => `/nowhere/${'x'.repeat(3000)}${i}.png`);
    const answer = await post<{ results: unknown[] }>(PATHS, { paths });
    expect(answer.status).toBe(200);
    expect(answer.body.results).toHaveLength(1000);
    // the launch token alone is refused before the body is looked at
    const page = await api.call({ method: 'POST', url: PATHS, payload: { paths } });
    expect(page.statusCode).toBe(403);
    const huge = await post<{ detail: string }>(PATHS, { paths: ['/'.repeat(17 * 1024 * 1024)] });
    expect([huge.status, huge.body.detail]).toEqual([400, 'The request body is too large.']);
    // nothing else takes one that large
    expect((await post(FOLDER, { path: 'x'.repeat(3_000_000) })).body).toEqual({
      detail: 'The request body is too large.',
    });
  });

  it('stops between files when whoever asked has gone', async () => {
    const paths = await pictures(4);
    await api.app.listen({ port: 0, host: '127.0.0.1' });
    const serverSockets: Socket[] = [];
    api.app.server.on('connection', (socket: Socket) => serverSockets.push(socket));
    let read = 0;
    let finished: () => void = () => {};
    const second = new Promise<void>((resolve) => (finished = resolve));
    onRead = async () => {
      read += 1;
      if (read !== 2) return;
      const closed = new Promise((resolve) => serverSockets[0]!.once('close', resolve));
      call.destroy();
      await closed;
      finished();
    };
    const payload = JSON.stringify({ paths });
    const call = httpRequest({
      port: (api.app.server.address() as AddressInfo).port,
      host: '127.0.0.1',
      method: 'POST',
      path: PATHS,
      agent: false,
      headers: {
        ...api.headers,
        host: HOST,
        'x-imageprep-launch-token': LAUNCH_TOKEN,
        'x-imageprep-main-token': MAIN_TOKEN,
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
      },
    });
    call.on('error', () => {});
    call.end(payload);
    await second;
    // the file in hand is finished, and no third one is read
    await vi.waitFor(async () => expect(await count(api, 'images_image')).toBe(2));
    await transfers.stop();
    expect(read).toBe(2);
    expect(await count(api, 'images_image')).toBe(2);
    await consistent(api);
  });
});

describe('a picture that is there already', () => {
  interface Answer {
    results: { status: string; id?: string; duplicate?: boolean }[];
  }
  const folder = async (name: string) =>
    (await api.json<{ id: string }>({ method: 'POST', url: '/api/v1/folders/', payload: { name } }))
      .body.id;

  it('is not imported into that folder again, whatever it is called', async () => {
    const [one] = await pictures(1);
    const again = await writeTemp(path.join(out, 'other'), 'renamed.png', png([0, 100, 100]));
    const first = await post<Answer>(PATHS, { paths: [one!] });
    const second = await post<Answer>(PATHS, { paths: [again, one!] });
    const there = { status: 'present', id: first.body.results[0]!.id };
    expect(second.body.results).toEqual([
      { index: 0, ...there },
      { index: 1, ...there },
    ]);
    expect(await names()).toEqual(['p0.png']);
    await consistent(api);
  });

  it('is skipped the second time even within one import', async () => {
    const a = await writeTemp(path.join(out, 'in'), 'a.png', png([7, 7, 7]));
    const b = await writeTemp(path.join(out, 'in'), 'b.png', png([7, 7, 7]));
    const answer = await post<Answer>(PATHS, { paths: [a, b] });
    expect(answer.body.results.map((r) => r.status)).toEqual(['ok', 'present']);
    expect(await names()).toEqual(['a.png']);
  });

  it('is imported into another folder as before, named as a duplicate', async () => {
    const [one] = await pictures(1);
    await post(PATHS, { paths: [one!] });
    const folderId = await folder('Trips');
    const inside = await post<Answer>(PATHS, { paths: [one!], folder_id: folderId });
    expect(inside.body.results).toMatchObject([{ status: 'ok', duplicate: true }]);
    const again = await post<Answer>(PATHS, { paths: [one!], folder_id: folderId });
    expect(again.body.results).toMatchObject([{ status: 'present' }]);
    expect(await names()).toEqual(['p0 (Duplicate).png', 'p0.png']);
  });

  it('does not count once it has been deleted', async () => {
    const [one] = await pictures(1);
    await post(PATHS, { paths: [one!] });
    await api.deps.db
      .updateTable('images_image')
      .set({ is_deleted: 1, deleted_at: '2026-12-09 00:00:00.000000' })
      .execute();
    const again = await post<Answer>(PATHS, { paths: [one!] });
    expect(again.body.results).toMatchObject([{ status: 'ok', duplicate: false }]);
    expect(await names()).toEqual(['p0.png', 'p0.png']);
    await consistent(api);
  });

  it('does not count when its file is gone: importing it again is how it is got back', async () => {
    const [one] = await pictures(1);
    await post(PATHS, { paths: [one!] });
    const row = await api.deps.db.selectFrom('images_image').select('file').executeTakeFirst();
    await api.lib.delete(row!.file);
    const again = await post<Answer>(PATHS, { paths: [one!] });
    expect(again.body.results).toMatchObject([{ status: 'ok', duplicate: true }]);
    // and the one that now has its file is what a third import finds
    const third = await post<Answer>(PATHS, { paths: [one!] });
    expect(third.body.results).toEqual([
      { index: 0, status: 'present', id: again.body.results[0]!.id },
    ]);
  });

  it('counts a file that cannot be looked at as gone', async () => {
    const [one] = await pictures(1);
    await post(PATHS, { paths: [one!] });
    vi.spyOn(api.lib, 'exists').mockRejectedValue(new Error('io'));
    const again = await post<Answer>(PATHS, { paths: [one!] });
    expect(again.body.results).toMatchObject([{ status: 'ok' }]);
  });

  it('does not count when it is another organization’s', async () => {
    const [one] = await pictures(1);
    await post(PATHS, { paths: [one!] });
    await api.deps.db
      .insertInto('accounts_organization')
      .values({
        name: 'Other',
        slug: 'other',
        is_active: 1,
        created_at: '2026-01-01 00:00:00.000000',
      })
      .execute();
    await api.deps.db.updateTable('images_image').set({ organization_id: 2 }).execute();
    const again = await post<Answer>(PATHS, { paths: [one!] });
    expect(again.body.results).toMatchObject([{ status: 'ok', duplicate: false }]);
  });

  it('lets a folder import run again after a Cancel finish the job without copies', async () => {
    const folderPath = path.join(out, 'pick');
    await pictures(4, folderPath);
    cancelAtRead(2);
    const first = await post(FOLDER, { path: folderPath, ...named });
    expect(first.body).toMatchObject({ imported: 2, stopped: 'cancelled' });
    onRead = null;
    const second = await post(FOLDER, { path: folderPath });
    expect(second.body).toMatchObject({
      found: 4,
      imported: 2,
      already_present: 2,
      duplicates: 0,
      refused_total: 0,
      stopped: null,
    });
    expect(await names()).toEqual(['p0.png', 'p1.png', 'p2.png', 'p3.png']);
    await consistent(api);
  });
});

describe('what is deleted while an import runs', () => {
  interface Stopped {
    results: { status: string }[];
    stopped: string | null;
  }
  const made = async (url: string, payload: object) =>
    (await api.json<{ id: string }>({ method: 'POST', url, payload })).body.id;
  const folder = () => made('/api/v1/folders/', { name: 'Trips' });
  const deleteFolder = async (id: string) =>
    expect((await api.call({ method: 'DELETE', url: `/api/v1/folders/${id}/` })).statusCode).toBe(
      204,
    );
  /** On the `at`th file read, the person deletes the folder. */
  function deleteAtRead(at: number, id: string) {
    let read = 0;
    onRead = async () => {
      read += 1;
      if (read === at) await deleteFolder(id);
    };
  }

  it('the folder a file import goes into: it stops and says so', async () => {
    const id = await folder();
    deleteAtRead(2, id);
    const paths = await pictures(4);
    const answer = await post<Stopped>(PATHS, { paths, folder_id: id });
    expect(answer.status).toBe(200);
    // the file being stored at that moment is not counted as refused: it was not at fault
    expect(answer.body.results.map((r) => r.status)).toEqual(['ok']);
    expect(answer.body.stopped).toBe('folder_not_found');
    expect(await count(api, 'images_image')).toBe(1);
    await consistent(api);
  });

  it('the folder, noticed between two files too', async () => {
    const id = await folder();
    // gone as soon as the first picture is in; the second file is no picture, so it never gets as far as a row
    await sql`CREATE TRIGGER gone AFTER INSERT ON images_image BEGIN
      UPDATE images_image SET folder_id = NULL; DELETE FROM images_folder; END`.execute(
      api.deps.db,
    );
    const paths = await pictures(1);
    paths.push(await writeTemp(path.join(out, 'in'), 'notes.txt', Buffer.from('text')));
    const answer = await post<Stopped>(PATHS, { paths, folder_id: id });
    expect(answer.body.results.map((r) => r.status)).toEqual(['ok']);
    expect(answer.body.stopped).toBe('folder_not_found');
  });

  it('the folder a folder import goes into', async () => {
    const id = await folder();
    deleteAtRead(2, id);
    const source = path.join(out, 'pick');
    await pictures(4, source);
    const answer = await post(FOLDER, { path: source, folder_id: id });
    expect(answer.body).toMatchObject({
      found: 4,
      imported: 1,
      refused_total: 0,
      stopped: 'folder_not_found',
    });
    await consistent(api);
  });

  it('the folder, before the first file of a folder import', async () => {
    const id = await folder();
    const source = path.join(out, 'pick');
    await pictures(2, source);
    const begin = transfers.begin;
    vi.spyOn(transfers, 'begin').mockImplementation((input) => {
      const one = begin(input);
      // the walk has found them: the folder goes now
      return {
        ...one,
        report: (done, total) => {
          one.report(done, total);
          if (total !== null) void deleteFolder(id);
        },
      };
    });
    const answer = await post(FOLDER, { path: source, folder_id: id });
    expect(answer.body).toMatchObject({ imported: 0, stopped: 'folder_not_found' });
  });

  it('a tag the files were to carry: they come in without it', async () => {
    const tag = (
      await api.json<{ id: number }>({
        method: 'POST',
        url: '/api/v1/tags/',
        payload: { name: 'holiday' },
      })
    ).body.id;
    onRead = async () => {
      onRead = null;
      await api.call({ method: 'DELETE', url: `/api/v1/tags/${tag}/` });
    };
    const answer = await post<Stopped>(PATHS, { paths: await pictures(2), tag_ids: [tag] });
    expect(answer.body.results.map((r) => r.status)).toEqual(['ok', 'ok']);
    expect(await api.deps.db.selectFrom('images_image_tags').selectAll().execute()).toEqual([]);
  });

  /** A bundle with a tag, a batch, a job and three folders, one inside the next, each with a picture. */
  async function exportedWithFolders(): Promise<string> {
    await exportedLibrary(3);
    let parent: string | null = null;
    const images = await api.deps.db.selectFrom('images_image').select('id').execute();
    for (const [index, name] of ['outer', 'middle', 'inner'].entries()) {
      const id: string = await made('/api/v1/folders/', { name, parent });
      parent = id;
      await api.deps.db
        .updateTable('images_image')
        .set({ folder_id: id.replaceAll('-', '') })
        .where('id', '=', images[index]!.id)
        .execute();
    }
    const file = path.join(out, 'folders.imageprep');
    expect((await post(EXPORT, { path: file })).status).toBe(200);
    return file;
  }

  /** Imports into a fresh library where `trigger` plays the person deleting what was just made. */
  async function importWhile(trigger: string | null, during?: (fresh: TestApi) => Promise<void>) {
    const file = await exportedWithFolders();
    const fresh = await app();
    if (trigger) await sql.raw(`CREATE TRIGGER gone ${trigger}`).execute(fresh.deps.db);
    if (during) await during(fresh);
    const answer = await post<{ counts: Record<string, number>; skipped: object }>(
      IMPORT,
      { path: file },
      fresh,
    );
    expect(answer.status).toBe(200);
    expect(answer.body.skipped).toEqual({});
    return { fresh, counts: answer.body.counts, held: await contents(fresh) };
  }

  const folderNames = async (a: TestApi) =>
    (await a.deps.db.selectFrom('images_folder').select('name').orderBy('name').execute()).map(
      (row) => row.name,
    );

  it('a library import: a folder, with what was to go in it', async () => {
    const { fresh, counts, held } = await importWhile(
      `AFTER INSERT ON images_folder WHEN NEW.name = 'outer'
       BEGIN DELETE FROM images_folder WHERE id = NEW.id; END`,
    );
    expect(await folderNames(fresh)).toEqual([]);
    expect(counts).toMatchObject({ images: 3, outputs: 3, history: 3, batch_images: 3 });
    expect(held.images.map((i) => i.folder_id)).toEqual([null, null, null]);
    await consistent(fresh);
  });

  it('a library import: the folders and the tag, once pictures are coming in', async () => {
    const { fresh, counts, held } = await importWhile(null, async (into) => {
      onRead = async () => {
        onRead = null;
        const { db } = into.deps;
        await db.deleteFrom('images_image_tags').execute();
        await db.deleteFrom('images_tag').execute();
        for (const name of ['inner', 'middle', 'outer'])
          await db.deleteFrom('images_folder').where('name', '=', name).execute();
      };
    });
    expect(await folderNames(fresh)).toEqual([]);
    expect(counts).toMatchObject({ images: 3, outputs: 3, batch_images: 3 });
    expect(held.tags).toEqual([]);
    await consistent(fresh);
  });

  it('a library import: a tag, as soon as it is made', async () => {
    const { fresh, held } = await importWhile(
      'AFTER INSERT ON images_tag BEGIN DELETE FROM images_tag WHERE id = NEW.id; END',
    );
    expect([held.images.length, held.tags]).toEqual([3, []]);
    await consistent(fresh);
  });

  it('a library import: a batch, whose pictures still come in', async () => {
    const { fresh, counts, held } = await importWhile(
      'AFTER INSERT ON batches_batch BEGIN DELETE FROM batches_batch WHERE id = NEW.id; END',
    );
    expect(counts).toMatchObject({ images: 3, outputs: 3, history: 3, batch_images: 0 });
    expect([held.batches, held.members]).toEqual([[], []]);
    expect(held.outputs).toHaveLength(3);
    await consistent(fresh);
  });

  it('a library import: a job, whose outputs and history lose it', async () => {
    const { fresh, counts } = await importWhile(
      `AFTER INSERT ON processing_processingjob
       BEGIN DELETE FROM processing_processingjob WHERE id = NEW.id; END`,
    );
    expect(counts).toMatchObject({ outputs: 3, history: 3 });
    const { db } = fresh.deps;
    const outputs = await db.selectFrom('images_outputimage').select('job_id').execute();
    const history = await db
      .selectFrom('processing_processinghistory')
      .select(['job_id', 'output_id'])
      .execute();
    expect(outputs.map((o) => o.job_id)).toEqual([null, null, null]);
    expect(history.map((h) => [h.job_id, h.output_id !== null])).toEqual(
      Array(3).fill([null, true]),
    );
    await consistent(fresh);
  });

  it('a library import: an output, whose history loses it', async () => {
    const { fresh, counts } = await importWhile(
      `AFTER INSERT ON images_outputimage
       BEGIN DELETE FROM images_outputimage WHERE id = NEW.id; END`,
    );
    expect(counts.history).toBe(3);
    const history = await fresh.deps.db
      .selectFrom('processing_processinghistory')
      .select('output_id')
      .execute();
    expect(history.map((h) => h.output_id)).toEqual([null, null, null]);
  });
});

describe('importing a folder', () => {
  it('tells how many there are once found, and stops between files', async () => {
    const folder = path.join(out, 'pick');
    await pictures(4, folder);
    const seen = cancelAtRead(2);
    const answer = await post(FOLDER, { path: folder, ...named });
    expect(seen[0]).toEqual({ done: 1, total: 4, cancelling: false });
    expect(answer.body).toMatchObject({ found: 4, imported: 2, stopped: 'cancelled' });
    expect(await count(api, 'images_image')).toBe(2);
    await consistent(api);
  });

  it('imports nothing when cancelled while it is still looking through the folder', async () => {
    const folder = path.join(out, 'pick');
    await pictures(2, folder);
    await pictures(2, path.join(folder, 'sub'));
    const ctx = { dataDirs: [api.dir], kinds: [] } as unknown as LibraryContext;
    let stop = false;
    const reports: [number, number | null][] = [];
    const result = await importFolder(ctx, {
      orgId: 1,
      userId: 1,
      folder,
      folderId: null,
      tagIds: [],
      tracker: {
        cancelled: () => stop,
        report: (done, total) => {
          reports.push([done, total]);
          if (done > 0) stop = true;
        },
        step: () => {},
      },
    });
    // the first folder's two were found, the walk went no further, and no total was ever claimed
    expect(reports).toEqual([
      [0, null],
      [2, null],
    ]);
    expect(result).toMatchObject({ found: 2, imported: 0, stopped: 'cancelled' });
  });
});

/** Pictures with a tag, a finished output and history each, all in one batch of one job: enough to stop a bundle part of
 *  the way through anything. */
async function exportedLibrary(images: number): Promise<string> {
  const { db } = api.deps;
  const tag = (
    await api.json<{ id: number }>({
      method: 'POST',
      url: '/api/v1/tags/',
      payload: { name: 'holiday', color: '#112233' },
    })
  ).body.id;
  const paths = await pictures(images);
  const answer = await post<{ results: { id: string }[] }>(PATHS, { paths, tag_ids: [tag] });
  const ids = answer.body.results.map((r) => r.id.replaceAll('-', ''));
  const batch = 'b'.repeat(32);
  const job = 'c'.repeat(32);
  const when = '2024-03-04 05:06:07.000000';
  await db
    .insertInto('batches_batch')
    .values({
      id: batch,
      name: 'Set',
      description: '',
      image_count: images,
      created_at: when,
      updated_at: when,
      created_by_id: 1,
      organization_id: 1,
    })
    .execute();
  await db
    .insertInto('processing_processingjob')
    .values({
      id: job,
      name: 'J',
      options_snapshot: '{"output_format":"png"}',
      status: 'completed',
      total_images: images,
      completed_images: images,
      failed_images: 0,
      error_summary: '[]',
      started_at: null,
      completed_at: null,
      created_at: when,
      batch_id: batch,
      created_by_id: 1,
      organization_id: 1,
      preset_id: null,
    })
    .execute();
  for (const [index, id] of ids.entries()) {
    await db
      .insertInto('batches_batchimage')
      .values({ batch_id: batch, image_id: id, order: index, added_at: when })
      .execute();
    const bytes = png([index, 4, 4], 20, 10);
    const key = `1/outputs/${id}/out.png`;
    const output = `${index}`.padStart(32, 'd');
    await api.lib.put(key, bytes);
    await db
      .insertInto('images_outputimage')
      .values({
        id: output,
        kind: 'variant',
        file: key,
        preset_label: 'Mine',
        format: 'png',
        width: 20,
        height: 10,
        file_size: bytes.length,
        quality: 80,
        ai_detection_score: null,
        ai_detection_engine: '',
        ai_score_details: '[]',
        quality_metrics: '{}',
        exif_data: '{}',
        created_at: when,
        job_id: job,
        source_id: id,
      })
      .execute();
    await db
      .insertInto('processing_processinghistory')
      .values({
        id: `${index}`.padStart(32, 'e'),
        operation: 'resize',
        parameters: '{}',
        status: 'success',
        error_message: '',
        duration_ms: 1,
        created_at: when,
        image_id: id,
        output_id: output,
        job_id: job,
      })
      .execute();
  }
  const file = path.join(out, 'lib.imageprep');
  expect((await post(EXPORT, { path: file })).status).toBe(200);
  return file;
}

/** What a library holds, without what differs from one import to the next (stored paths, row numbers, times). */
async function contents(a: TestApi) {
  const { db } = a.deps;
  return {
    images: await db
      .selectFrom('images_image')
      .select(['id', 'filename', 'content_hash', 'folder_id', 'notes'])
      .orderBy('id')
      .execute(),
    tags: await db
      .selectFrom('images_image_tags as l')
      .innerJoin('images_tag as t', 't.id', 'l.tag_id')
      .select(['l.image_id', 't.name'])
      .orderBy('l.image_id')
      .execute(),
    outputs: await db
      .selectFrom('images_outputimage')
      .select(['id', 'source_id', 'file_size', 'job_id'])
      .orderBy('id')
      .execute(),
    history: await db
      .selectFrom('processing_processinghistory')
      .select(['id', 'image_id', 'output_id', 'job_id', 'operation'])
      .orderBy('id')
      .execute(),
    // a batch is known by its name, not by an id that travels
    jobs: await db
      .selectFrom('processing_processingjob as j')
      .innerJoin('batches_batch as b', 'b.id', 'j.batch_id')
      .select(['j.id', 'b.name', 'j.status'])
      .execute(),
    batches: await db.selectFrom('batches_batch').select('name').execute(),
    members: await db
      .selectFrom('batches_batchimage as m')
      .innerJoin('batches_batch as b', 'b.id', 'm.batch_id')
      .select(['b.name', 'm.image_id', 'm.order'])
      .orderBy('m.image_id')
      .execute(),
  };
}

describe('exporting the library', () => {
  const target = () => path.join(out, 'again.imageprep');

  /** The export answers that it was cancelled, the folder holds what it held, and the same export then works. */
  async function leftNothing(before: string[]): Promise<void> {
    expect((await readdir(out)).sort()).toEqual(before);
    vi.restoreAllMocks();
    expect((await post(EXPORT, { path: target() })).status).toBe(200);
  }

  const exportCancelled = () => post(EXPORT, { path: target(), ...named });

  it('counts every file, and stops before the next one: a 409 cancelled', async () => {
    await exportedLibrary(3);
    const before = (await readdir(out)).sort();
    const open = api.lib.openSized.bind(api.lib);
    const seen: TransferStatus[] = [];
    let files = 0;
    vi.spyOn(api.lib, 'openSized').mockImplementation(async (key) => {
      files += 1;
      if (files === 3) {
        seen.push(await status());
        await cancel();
        // the partial file is there while it runs
        expect((await readdir(out)).some((name) => name.endsWith('.part'))).toBe(true);
      }
      return open(key);
    });
    const answer = await exportCancelled();
    expect(seen).toEqual([{ done: 2, total: 6, cancelling: false }]);
    expect(answer).toMatchObject({ status: 409, body: { code: 'cancelled' } });
    expect(files).toBe(3);
    await leftNothing(before);
  });

  it('stops between the chunks of one stored file', async () => {
    await exportedLibrary(2);
    const before = (await readdir(out)).sort();
    const open = api.lib.openSized.bind(api.lib);
    let chunks = 0;
    let files = 0;
    vi.spyOn(api.lib, 'openSized').mockImplementation(async (key) => {
      files += 1;
      const real = await open(key);
      real.stream.destroy();
      // the whole file, a byte at a time, with Cancel after the first
      const stream = Readable.from(
        (async function* () {
          for (let i = 0; i < real.size; i += 1) {
            chunks += 1;
            yield Buffer.alloc(1);
            if (i === 0) await cancel();
          }
        })(),
        { objectMode: false, highWaterMark: 1 },
      );
      return { ...real, stream: stream as unknown as typeof real.stream };
    });
    expect((await exportCancelled()).status).toBe(409);
    // the rest of that file is left unread, and no other is opened
    expect(chunks).toBeLessThan(10);
    expect(files).toBe(1);
    await leftNothing(before);
  });

  it('stops while it writes a table', async () => {
    await exportedLibrary(2);
    const before = (await readdir(out)).sort();
    const add = ZipWriter.prototype.addFile;
    const written: string[] = [];
    vi.spyOn(ZipWriter.prototype, 'addFile').mockImplementation(async function (
      this: ZipWriter,
      name,
      source,
      options,
    ) {
      if (name === 'tables/images.jsonl') await cancel();
      await add.call(this, name, source, options);
      written.push(name);
    });
    expect((await exportCancelled()).status).toBe(409);
    expect(written).not.toContain('tables/images.jsonl');
    await leftNothing(before);
  });

  it('counts a Cancel up to the last moment before the file is put in place', async () => {
    await exportedLibrary(1);
    const before = (await readdir(out)).sort();
    const finish = ZipWriter.prototype.finish;
    vi.spyOn(ZipWriter.prototype, 'finish').mockImplementation(async function (this: ZipWriter) {
      await finish.call(this);
      await cancel();
    });
    expect((await exportCancelled()).status).toBe(409);
    await leftNothing(before);
  });

  it('is stopped by a closing engine, which waits for the partial file to go', async () => {
    await exportedLibrary(2);
    const before = (await readdir(out)).sort();
    const open = api.lib.openSized.bind(api.lib);
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let reached: () => void = () => {};
    const started = new Promise<void>((resolve) => (reached = resolve));
    vi.spyOn(api.lib, 'openSized').mockImplementation(async (key) => {
      reached();
      await held;
      return open(key);
    });
    const exporting = post(EXPORT, { path: target(), ...named });
    await started;
    let closed = false;
    const closing = api.app.close().then(() => (closed = true));
    await vi.waitFor(() => expect(transfers.status(ID)!.cancelling).toBe(true));
    expect(closed).toBe(false);
    release();
    await closing;
    expect((await readdir(out)).sort()).toEqual(before);
    expect((await exporting).status).toBe(409);
  });
});

describe('importing a library', () => {
  /** The bundle imported in one go, into its own fresh library. */
  async function uninterrupted(file: string) {
    const fresh = await app();
    expect((await post(IMPORT, { path: file }, fresh)).status).toBe(200);
    return contents(fresh);
  }

  it('keeps the pictures it finished, whole and in their batches, and a rerun adds the rest', async () => {
    const file = await exportedLibrary(4);
    const whole = await uninterrupted(file);
    const fresh = await app();
    const seen = cancelAtRead(2, fresh);
    const answer = await post<{ counts: Record<string, number> }>(
      IMPORT,
      { path: file, ...named },
      fresh,
    );
    expect(seen[0]).toEqual({ done: 1, total: 8, cancelling: false });
    expect(answer.body).toMatchObject({
      stopped: 'cancelled',
      counts: { images: 2, outputs: 0, history: 0, batch_images: 2 },
      skipped: {},
    });
    expect(await count(fresh, 'images_image')).toBe(2);
    await consistent(fresh);

    onRead = null;
    const again = await post(IMPORT, { path: file }, fresh);
    expect(again.body).toMatchObject({
      stopped: null,
      duplicates: 2,
      skipped: {},
      counts: { images: 2, outputs: 4, history: 4, batches: 0, batch_images: 2 },
    });
    expect(await contents(fresh)).toEqual(whole);
    await consistent(fresh);
  });

  it('stops between outputs too, and a rerun copies no picture', async () => {
    const file = await exportedLibrary(3);
    const whole = await uninterrupted(file);
    const fresh = await app();
    let sized = 0;
    const size: UploadProbe['headerSize'] = probe.headerSize;
    vi.spyOn(probe, 'headerSize').mockImplementation(async (data, limits) => {
      sized += 1;
      if (sized === 2) await cancel(fresh);
      return size(data, limits);
    });
    const answer = await post(IMPORT, { path: file, ...named }, fresh);
    expect(answer.body).toMatchObject({
      stopped: 'cancelled',
      counts: { images: 3, outputs: 2, history: 0, batch_images: 3 },
    });
    await consistent(fresh);

    vi.restoreAllMocks();
    const again = await post(IMPORT, { path: file }, fresh);
    expect(again.body).toMatchObject({
      stopped: null,
      duplicates: 3,
      skipped: {},
      counts: { images: 0, outputs: 1, history: 3, jobs: 0 },
    });
    expect(await contents(fresh)).toEqual(whole);
    await consistent(fresh);
  });

  it('stops before it has brought anything in', async () => {
    const file = await exportedLibrary(2);
    const fresh = await app();
    await cancel(fresh);
    const answer = await post(IMPORT, { path: file, ...named }, fresh);
    expect(answer.body).toMatchObject({
      stopped: 'cancelled',
      counts: { tags: 0, images: 0, batches: 0 },
      skipped: {},
    });
    await consistent(fresh);
  });
});
