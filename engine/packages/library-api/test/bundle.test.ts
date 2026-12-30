// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Export, import, dedupe and hostile archives.
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sql } from 'kysely';
import { HttpError } from '@imageprep/contract';
import { toDbDate } from '@imageprep/db';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ZipWriter, writableSink } from '@imageprep/storage';
import type { LibraryContext, PresetPort } from '../src/format.js';
import { collectRows, importLibrary, MAX_FOLDERS, MAX_FOLDER_DEPTH } from '../src/bundle.js';
import { makeLibraryApp, png, sha256, writeTemp, type TestApi } from './helpers.js';
import { sketch, sketches, sketchKind } from './sketch.js';

const EXPORT = '/api/v1/library/export/';
const IMPORT = '/api/v1/library/import/';

let api: TestApi;
let out: string;

beforeEach(async () => {
  api = await makeLibraryApp();
  out = path.join(api.dir, '..', `out-${path.basename(api.dir)}`);
  await mkdir(out, { recursive: true });
});
afterEach(async () => {
  await api.close();
});

interface BundleBody {
  code: string;
  counts: Record<string, number>;
  skipped: Record<string, number>;
  duplicates: number;
  bytes: number;
  missing_files: number;
}

const run = async (a: TestApi, file: string, url = IMPORT) =>
  a.json<BundleBody>({ method: 'POST', url, payload: { path: file }, main: true });

/** A zip with a manifest and the given entries (`false` manifest: none). */
async function build(
  file: string,
  entries: Record<string, Buffer | string>,
  options: { manifest?: Record<string, unknown> | false; method?: 'store' | 'deflate' } = {},
): Promise<string> {
  const sink = createWriteStream(file);
  const zip = new ZipWriter(writableSink(sink));
  if (options.manifest !== false) {
    const fields = { format: 'imageprep-library', schema_version: 1, app_version: 't', counts: {} };
    await zip.addBuffer(
      'manifest.json',
      Buffer.from(JSON.stringify({ ...fields, ...options.manifest })),
    );
  }
  for (const [name, data] of Object.entries(entries)) {
    // as an export does it: pictures are stored, tables compressed
    const method = options.method ?? (name.startsWith('files/') ? 'store' : 'deflate');
    await zip.addBuffer(name, Buffer.from(data), { method });
  }
  await zip.finish();
  await new Promise<void>((r) => sink.end(r));
  return file;
}

const table = (...rows: unknown[]): Buffer =>
  Buffer.from(rows.map((r) => JSON.stringify(r) + '\n').join(''));
const imageRow = (data: Buffer, extra: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  sha256: sha256(data),
  filename: 'a.png',
  ...extra,
});

async function importOne(
  row: Record<string, unknown>,
  data: Buffer,
  extra: Record<string, Buffer | string> = {},
) {
  const file = await build(path.join(out, `${randomUUID()}.imageprep`), {
    [`files/images/${row.id}`]: data,
    'tables/images.jsonl': table(row),
    ...extra,
  });
  return run(api, file);
}

async function count(
  table_: 'images_image' | 'images_tag' | 'images_folder' | 'images_outputimage' | 'batches_batch',
) {
  return (await api.deps.db.selectFrom(table_).select('id').execute()).length;
}

/** One tag, nested folders, a batch, two images (one tagged and scored), an output, history and a soft-deleted image. */
async function populate(a: TestApi) {
  const { db } = a.deps;
  const tag = (
    await a.json<{ id: number }>({
      method: 'POST',
      url: '/api/v1/tags/',
      payload: { name: 'holiday', color: '#112233' },
    })
  ).body.id;
  const root = (
    await a.json<{ id: string }>({
      method: 'POST',
      url: '/api/v1/folders/',
      payload: { name: 'Trips' },
    })
  ).body.id;
  const child = (
    await a.json<{ id: string }>({
      method: 'POST',
      url: '/api/v1/folders/',
      payload: { name: 'Rome', parent: root },
    })
  ).body.id;
  const dir = path.join(out, 'in');
  const r = await a.json<{ results: { id: string }[] }>({
    method: 'POST',
    url: '/api/v1/images/import/',
    main: true,
    payload: {
      paths: [
        await writeTemp(dir, 'one.png', png([1, 2, 3])),
        await writeTemp(dir, 'two.png', png([9, 8, 7])),
        await writeTemp(dir, 'gone.png', png([5, 5, 5])),
      ],
      tag_ids: [tag],
    },
  });
  const [one, two, gone] = r.body.results.map((x) => x.id.replaceAll('-', ''));
  await db
    .updateTable('images_image')
    .set({
      folder_id: child.replaceAll('-', ''),
      notes: 'n',
      ai_detection_score: 0.25,
      created_at: '2024-03-04 05:06:07.000000',
    })
    .where('id', '=', one!)
    .execute();
  await db
    .updateTable('images_image')
    .set({ is_deleted: 1, deleted_at: '2026-01-01 00:00:00.000000' })
    .where('id', '=', gone!)
    .execute();
  await db.deleteFrom('images_image_tags').where('image_id', 'in', [two!, gone!]).execute();
  const batch = 'b'.repeat(32);
  await db
    .insertInto('batches_batch')
    .values({
      id: batch,
      name: 'Set',
      description: '',
      image_count: 1,
      created_at: '2024-03-04 05:06:07.000000',
      updated_at: '2024-03-04 05:06:07.000000',
      created_by_id: 1,
      organization_id: 1,
    })
    .execute();
  await db
    .insertInto('batches_batchimage')
    .values([
      { batch_id: batch, image_id: one!, order: 3, added_at: '2024-03-04 05:06:07.000000' },
      { batch_id: batch, image_id: gone!, order: 4, added_at: '2024-03-04 05:06:07.000000' },
    ])
    .execute();
  const job = 'c'.repeat(32);
  await db
    .insertInto('processing_processingjob')
    .values({
      id: job,
      name: 'J',
      options_snapshot: '{"output_format":"webp"}',
      status: 'completed',
      total_images: 1,
      completed_images: 1,
      failed_images: 0,
      error_summary: '[]',
      started_at: null,
      completed_at: null,
      created_at: '2024-03-04 05:06:07.000000',
      batch_id: batch,
      created_by_id: 1,
      organization_id: 1,
      preset_id: null,
    })
    .execute();
  const outBytes = png([4, 4, 4], 20, 10);
  const outputId = 'd'.repeat(32);
  const key = `1/outputs/${one!}/out.png`;
  await a.lib.put(key, outBytes);
  await db
    .insertInto('images_outputimage')
    .values({
      id: outputId,
      kind: 'variant',
      file: key,
      preset_label: 'Mine',
      format: 'png',
      width: 20,
      height: 10,
      file_size: outBytes.length,
      quality: 80,
      ai_detection_score: 0.5,
      ai_detection_engine: '',
      ai_score_details: '[]',
      quality_metrics: '{"ssim":0.9}',
      exif_data: '{"Make":"x"}',
      created_at: '2024-03-04 05:06:07.000000',
      job_id: job,
      source_id: one!,
    })
    .execute();
  await db
    .insertInto('processing_processinghistory')
    .values({
      id: 'e'.repeat(32),
      operation: 'resize',
      parameters: '{"w":20}',
      status: 'success',
      error_message: '',
      duration_ms: 12,
      created_at: '2024-03-04 05:06:07.000000',
      image_id: one!,
      output_id: outputId,
      job_id: job,
    })
    .execute();
  return { one: one!, two: two!, gone: gone! };
}

describe('round trip', () => {
  it('a library exported here imports into a fresh one', async () => {
    const ids = await populate(api);
    const file = path.join(out, 'lib.imageprep');
    const exported = await run(api, file, EXPORT);
    expect(exported.status).toBe(200);
    expect(exported.body.counts).toMatchObject({
      tags: 1,
      folders: 2,
      images: 2,
      outputs: 1,
      history: 1,
      batch_images: 1,
      batches: 1,
      jobs: 1,
    });
    expect(exported.body.missing_files).toBe(0);
    expect(exported.body.bytes).toBeGreaterThan(100);

    const fresh = await makeLibraryApp();
    try {
      const imported = await run(fresh, file);
      expect(imported.status).toBe(200);
      expect(imported.body.counts).toMatchObject({
        tags: 1,
        folders: 2,
        images: 2,
        outputs: 1,
        history: 1,
        batch_images: 1,
        batches: 1,
        jobs: 1,
      });
      expect(imported.body.skipped).toEqual({});
      const images = await fresh.deps.db
        .selectFrom('images_image')
        .selectAll()
        .orderBy('filename')
        .execute();
      expect(images.map((i) => i.filename)).toEqual(['one.png', 'two.png']);
      const one = images[0]!;
      // identity is the bundle's id, and the row comes back as it left
      expect(one.id).toBe(ids.one);
      expect(one).toMatchObject({ notes: 'n', ai_detection_score: 0.25, width: 40, height: 30 });
      expect(one.created_at.startsWith('2024-03-04 05:06:07')).toBe(true);
      expect(await fresh.lib.read(one.file, 1 << 20)).toEqual(png([1, 2, 3]));
      expect(
        await fresh.deps.db.selectFrom('images_image_tags').select('image_id').execute(),
      ).toEqual([{ image_id: ids.one }]);
      const folders = await fresh.deps.db
        .selectFrom('images_folder')
        .select(['name', 'parent_id', 'id'])
        .execute();
      const rome = folders.find((f) => f.name === 'Rome')!;
      expect(rome.parent_id).toBe(folders.find((f) => f.name === 'Trips')!.id);
      expect(one.folder_id).toBe(rome.id);
      expect(
        (
          await fresh.deps.db
            .selectFrom('batches_batch')
            .select('image_count')
            .executeTakeFirstOrThrow()
        ).image_count,
      ).toBe(1);
      const output = await fresh.deps.db
        .selectFrom('images_outputimage')
        .selectAll()
        .executeTakeFirstOrThrow();
      expect(output).toMatchObject({
        kind: 'variant',
        width: 20,
        height: 10,
        quality: 80,
        preset_label: 'Mine',
      });
      // the soft-deleted image never travelled
      expect(
        await fresh.deps.db.selectFrom('batches_batchimage').select('image_id').execute(),
      ).toEqual([{ image_id: ids.one }]);

      // importing again adds nothing
      const again = await run(fresh, file);
      expect(again.body.counts).toEqual(
        Object.fromEntries(Object.keys(imported.body.counts).map((k) => [k, 0])),
      );
      expect(again.body.duplicates).toBe(2);
      expect(await fresh.deps.db.selectFrom('images_image').select('id').execute()).toHaveLength(2);
    } finally {
      await fresh.close();
    }
  });

  it('a rerun completes what a dead run left out', async () => {
    await populate(api);
    const file = path.join(out, 'lib.imageprep');
    await run(api, file, EXPORT);
    const fresh = await makeLibraryApp();
    try {
      await run(fresh, file);
      await fresh.deps.db.deleteFrom('processing_processinghistory').execute();
      await fresh.deps.db.deleteFrom('images_outputimage').execute();
      await fresh.deps.db.deleteFrom('images_image_tags').execute();
      const again = await run(fresh, file);
      expect(again.body.counts).toMatchObject({ outputs: 1, history: 1, images: 0 });
      expect(
        await fresh.deps.db.selectFrom('images_image_tags').select('image_id').execute(),
      ).toHaveLength(1);
    } finally {
      await fresh.close();
    }
  });

  it('two live images with the same bytes stay two; the library’s own same-bytes image is a duplicate', async () => {
    const data = png();
    const a = imageRow(data, { filename: 'a.png' });
    const b = imageRow(data, { filename: 'b.png' });
    const file = await build(path.join(out, 'two.imageprep'), {
      [`files/images/${a.id}`]: data,
      [`files/images/${b.id}`]: data,
      'tables/images.jsonl': table(a, b),
    });
    const body = (await run(api, file)).body;
    expect(body.counts.images).toBe(2);
    expect(await count('images_image')).toBe(2);
    const other = await makeLibraryApp();
    try {
      await writeTemp(path.join(out, 'x'), 'own.png', data);
      await other.json({
        method: 'POST',
        url: '/api/v1/images/import/',
        main: true,
        payload: { paths: [path.join(out, 'x', 'own.png')] },
      });
      const r = await run(other, file);
      expect(r.body.duplicates).toBe(2);
      expect(await other.deps.db.selectFrom('images_image').select('id').execute()).toHaveLength(1);
    } finally {
      await other.close();
    }
  });

  it('a duplicate output id is stored once', async () => {
    const data = png();
    const image = imageRow(data);
    const outData = png([3, 3, 3]);
    const output = {
      id: randomUUID(),
      sha256: sha256(outData),
      kind: 'variant',
      source_id: image.id,
    };
    const r = await importOne(image, data, {
      [`files/outputs/${output.id}`]: outData,
      'tables/outputs.jsonl': table(output, output),
    });
    expect(r.body.counts.outputs).toBe(1);
    expect(r.body.skipped).toEqual({ invalid_row: 1 });
  });

  it('does not touch another organization', async () => {
    await populate(api);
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
      .values({ name: 'secret', color: '#000000', organization_id: 2 })
      .execute();
    const file = path.join(out, 'lib.imageprep');
    const r = await run(api, file, EXPORT);
    expect(r.body.counts.tags).toBe(1);
    const entries = await readFile(file);
    expect(entries.includes(Buffer.from('secret'))).toBe(false);
  });

  it('matches the suffix without case and counts a missing file', async () => {
    const { one } = await populate(api);
    const row = await api.deps.db
      .selectFrom('images_image')
      .select('file')
      .where('id', '=', one)
      .executeTakeFirstOrThrow();
    await api.lib.delete(row.file);
    const r = await run(api, path.join(out, 'LIB.IMAGEPREP'), EXPORT);
    expect(r.status).toBe(200);
    expect(r.body.missing_files).toBeGreaterThanOrEqual(1);
    expect(r.body.counts.images).toBe(1);
    expect(r.body.counts.history).toBe(0);
  });

  it('two imports cannot run at once', async () => {
    const data = png();
    const row = imageRow(data);
    const file = await build(path.join(out, 'a.imageprep'), {
      [`files/images/${row.id}`]: data,
      'tables/images.jsonl': table(row),
    });
    const [x, y] = await Promise.all([run(api, file), run(api, file)]);
    expect([x.status, y.status].sort()).toContain(200);
    for (const r of [x, y])
      if (r.status !== 200) expect([r.status, r.body.code]).toEqual([409, 'busy']);
  });
});

describe('one import at a time', () => {
  // The check and the mark are one synchronous step before the first await, so the second call always sees the first.
  it('refuses a second import as busy while one runs, and takes the next one after', async () => {
    const ctx = { deps: { db: {} }, dataDirs: [] } as unknown as LibraryContext;
    const gone = path.join(out, 'gone.imageprep');
    const first = importLibrary(ctx, 1, 1, gone);
    await expect(importLibrary(ctx, 1, 1, gone)).rejects.toMatchObject({ code: 'busy' });
    await expect(first).rejects.toMatchObject({ code: 'not_found' });
    await expect(importLibrary(ctx, 1, 1, gone)).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('export refusals', () => {
  it.each([
    ['relative.imageprep', 'invalid_path', 400],
    // the other OS's absolute form is a relative name here: nothing is written into the working folder
    [process.platform === 'win32' ? 'C:x.imageprep' : 'C:\\x.imageprep', 'invalid_path', 400],
    ['/tmp/x/../y.imageprep', 'invalid_path', 400],
    ['/nonexistent-folder-xyz/a.imageprep', 'invalid_path', 400],
  ])('bad path %s', async (p, code, status) => {
    const r = await run(api, p, EXPORT);
    expect([r.status, r.body.code]).toEqual([status, code]);
  });

  it('A-29: a name the file system refuses is a 400', async () => {
    const r = await run(api, path.join(out, `${'x'.repeat(300)}.imageprep`), EXPORT);
    expect([r.status, r.body.code]).toEqual([400, 'invalid_path']);
    expect(await readdir(out)).toEqual([]);
  });

  it('wants the extension, never writes over a file, never into the app folder', async () => {
    expect((await run(api, path.join(out, 'a.zip'), EXPORT)).body.code).toBe('bad_extension');
    expect((await run(api, path.join(out, '.imageprep'), EXPORT)).body.code).toBe('bad_extension');
    const target = await writeTemp(out, 'a.imageprep', 'keep');
    const r = await run(api, target, EXPORT);
    expect([r.status, r.body.code]).toEqual([409, 'exists']);
    expect(await readFile(target, 'utf8')).toBe('keep');
    expect((await run(api, path.join(api.dir, 'library', 'a.imageprep'), EXPORT)).body.code).toBe(
      'inside_library',
    );
    expect((await readdir(out)).filter((n) => n.endsWith('.part'))).toEqual([]);
  });
});

describe('hostile archives', () => {
  it('not a zip', async () => {
    const file = await writeTemp(out, 'a.imageprep', 'this is not a zip'.repeat(5));
    expect((await run(api, file)).body.code).toBe('invalid_archive');
    expect((await run(api, await writeTemp(out, 'b.txt', 'x'))).body.code).toBe('bad_extension');
    expect((await run(api, path.join(out, 'missing.imageprep'))).status).toBe(404);
  });

  it.each([
    '../evil',
    '/abs',
    'files/images/not-a-uuid',
    'other.txt',
    'tables/images.jsonl/',
    'files/images/../x',
  ])('refuses the entry name %s', async (name) => {
    const r = await run(api, await build(path.join(out, 'a.imageprep'), { [name]: 'x' }));
    expect(r.body.code).toBe('invalid_archive');
  });

  it('refuses an unknown table, a table bomb, an endless line and other methods', async () => {
    expect(
      (await run(api, await build(path.join(out, 'a.imageprep'), { 'tables/evil.jsonl': '{}\n' })))
        .body.code,
    ).toBe('unknown_table');
    const bomb = await build(path.join(out, 'b.imageprep'), {
      'tables/tags.jsonl': Buffer.alloc(8 << 20, 0x20),
    });
    expect((await run(api, bomb)).body.code).toBe('invalid_archive');
    const endless = await build(path.join(out, 'c.imageprep'), {
      'tables/tags.jsonl': Buffer.from('{"id":1,"name":"' + 'x'.repeat(1 << 21) + '"}\n'),
    });
    expect((await run(api, endless)).body.code).toBe('invalid_archive');
    const noise = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7919) % 251));
    const patched = await build(
      path.join(out, 'd.imageprep'),
      { 'tables/tags.jsonl': noise },
      { method: 'store' },
    );
    const bytes = await readFile(patched);
    // method 12 (bzip2) in every central header
    for (let i = 0; i + 12 < bytes.length; i++)
      if (bytes.readUInt32LE(i) === 0x02014b50) bytes.writeUInt16LE(12, i + 10);
    await writeFile(patched, bytes);
    expect((await run(api, patched)).body.code).toBe('invalid_archive');
  });

  it('refuses a duplicate entry, an encrypted entry and sizes beyond what the archive could hold', async () => {
    const dup = await build(path.join(out, 'a.imageprep'), {});
    const sink = createWriteStream(path.join(out, 'dup.imageprep'));
    const zip = new ZipWriter(writableSink(sink));
    await zip.addBuffer('manifest.json', Buffer.from('{}'));
    await zip.addBuffer('manifest.json', Buffer.from('{}'));
    await zip.finish();
    await new Promise<void>((r) => sink.end(r));
    expect((await run(api, path.join(out, 'dup.imageprep'))).body.code).toBe('invalid_archive');
    const enc = await build(path.join(out, 'enc.imageprep'), {
      'tables/tags.jsonl': table({ id: 1, name: 'x' }),
    });
    const bytes = await readFile(enc);
    for (let i = 0; i + 10 < bytes.length; i++)
      if (bytes.readUInt32LE(i) === 0x02014b50)
        bytes.writeUInt16LE(bytes.readUInt16LE(i + 8) | 1, i + 8);
    await writeFile(enc, bytes);
    expect((await run(api, enc)).body.code).toBe('invalid_archive');
    const lie = await build(path.join(out, 'lie.imageprep'), {
      'tables/tags.jsonl': table({ id: 1, name: 'x' }),
    });
    const lb = await readFile(lie);
    for (let i = 0; i + 28 < lb.length; i++)
      if (lb.readUInt32LE(i) === 0x02014b50) lb.writeUInt32LE(0xfffffff0, i + 24);
    await writeFile(lie, lb);
    expect((await run(api, lie)).body.code).toBe('invalid_archive');
    void dup;
  });

  it('refuses a small file that would unpack to a large one: a compressed picture, and pictures that share their bytes', async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    const padded = Buffer.concat([png(), Buffer.alloc(1 << 20)]);
    const deflated = await build(
      path.join(out, 'deflated.imageprep'),
      { [`files/images/${a}`]: padded },
      { method: 'deflate' },
    );
    expect((await run(api, deflated)).body.code).toBe('invalid_archive');

    // Two pictures, then the second's own bytes cut out and its central header pointed at the first's
    const whole = await readFile(
      await build(path.join(out, 'whole.imageprep'), {
        [`files/images/${a}`]: padded,
        [`files/images/${b}`]: padded,
      }),
    );
    const end = whole.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    const directory = whole.readUInt32LE(end + 16);
    const headers: number[] = [];
    for (let at = directory; at < end;)
      if (whole.readUInt32LE(at) === 0x02014b50) {
        headers.push(at);
        at += 46 + whole.readUInt16LE(at + 28) + whole.readUInt16LE(at + 30);
      } else break;
    const [first, second] = headers.slice(-2) as [number, number];
    const cut = whole.readUInt32LE(second + 42);
    whole.writeUInt32LE(whole.readUInt32LE(first + 42), second + 42);
    whole.writeUInt32LE(cut, end + 16);
    const shared = path.join(out, 'shared.imageprep');
    await writeFile(shared, Buffer.concat([whole.subarray(0, cut), whole.subarray(directory)]));
    expect((await run(api, shared)).body.code).toBe('invalid_archive');
  });

  it('refuses a corrupt entry', async () => {
    const file = await build(
      path.join(out, 'a.imageprep'),
      { 'tables/tags.jsonl': table({ id: 1, name: 'x' }) },
      { method: 'store' },
    );
    const bytes = await readFile(file);
    const at = bytes.indexOf('"name"');
    bytes[at + 2] = (bytes[at + 2] ?? 0) ^ 0xff;
    await writeFile(file, bytes);
    expect((await run(api, file)).body.code).toBe('invalid_archive');
  });

  it('refuses a newer schema clearly, and bad manifests', async () => {
    const newer = await build(
      path.join(out, 'a.imageprep'),
      {},
      { manifest: { schema_version: 2 } },
    );
    const r = await run(api, newer);
    expect([r.status, r.body.code]).toEqual([409, 'schema_too_new']);
    for (const [i, manifest] of (
      [
        { format: 'other' },
        { schema_version: 0 },
        { schema_version: 'x' },
        { schema_version: true },
      ] as Record<string, unknown>[]
    ).entries()) {
      const file = await build(path.join(out, `m${i}.imageprep`), {}, { manifest });
      expect((await run(api, file)).body.code).toBe('invalid_archive');
    }
    expect(
      (await run(api, await build(path.join(out, 'none.imageprep'), {}, { manifest: false }))).body
        .code,
    ).toBe('invalid_archive');
    const junk = path.join(out, 'junk.imageprep');
    const sink = createWriteStream(junk);
    const zip = new ZipWriter(writableSink(sink));
    await zip.addBuffer('manifest.json', Buffer.from('not json'));
    await zip.finish();
    await new Promise<void>((r2) => sink.end(r2));
    expect((await run(api, junk)).body.code).toBe('invalid_archive');
  });

  it('the path rules apply to the bundle', async () => {
    expect((await run(api, 'relative.imageprep')).body.code).toBe('invalid_path');
    await mkdir(path.join(api.dir, 'library'), { recursive: true });
    const inside = await writeTemp(path.join(api.dir, 'library'), 'a.imageprep', 'x');
    expect((await run(api, inside)).body.code).toBe('inside_library');
  });
});

describe('hostile rows', () => {
  it('takes a good hand-made bundle', async () => {
    const data = png();
    const r = await importOne(imageRow(data), data);
    expect([r.status, r.body.counts.images, r.body.skipped]).toEqual([200, 1, {}]);
  });

  it('refuses a hash that does not match, and a lying hash cannot hide a duplicate', async () => {
    const data = png();
    const r = await importOne(imageRow(data, { sha256: '0'.repeat(64) }), data);
    expect(r.body.skipped).toEqual({ hash_mismatch: 1 });
    expect(await count('images_image')).toBe(0);
    await importOne(imageRow(data), data);
    const again = await importOne(imageRow(data), data);
    expect(again.body.duplicates).toBe(1);
    expect(await count('images_image')).toBe(1);
  });

  it.each([
    [{ sha256: 'nope' }, 'invalid_row'],
    [{ filename: '' }, 'invalid_filename'],
  ])('a bad image row %j is %s', async (change, code) => {
    const data = png();
    expect((await importOne(imageRow(data, change), data)).body.skipped).toEqual({ [code]: 1 });
  });

  it('skips a file of a kind it does not know', async () => {
    const data = sketch();
    const r = await importOne(imageRow(data, { filename: 'draft.skt' }), data);
    expect(r.body.skipped).toEqual({ unsupported_type: 1 });
    expect(await count('images_image')).toBe(0);
  });

  it('refuses a file that is not an image, an image bomb and an oversize file', async () => {
    const junk = Buffer.from('MZ not an image'.repeat(5));
    expect((await importOne(imageRow(junk), junk)).body.skipped).toEqual({ unsupported_type: 1 });
    await api.close();
    api = await makeLibraryApp({ api: { limits: { maxDimension: 20 } } });
    const data = png();
    expect((await importOne(imageRow(data), data)).body.skipped).toEqual({
      dimension_too_large: 1,
    });
    await api.close();
    api = await makeLibraryApp({ api: { limits: { maxFileSize: 50 } } });
    expect((await importOne(imageRow(data), data)).body.skipped).toEqual({ file_too_large: 1 });
  });

  it('counts rows with unknown fields, ids or json instead of trusting them', async () => {
    const data = png();
    const good = imageRow(data);
    const rows = [
      { id: 'x', evil: 1 },
      [1, 2],
      { sha256: 'x' },
      imageRow(data, { id: 'not-a-uuid' }),
      imageRow(data, { organization: 7 }),
    ];
    const file = await build(path.join(out, 'a.imageprep'), {
      [`files/images/${good.id}`]: data,
      'tables/images.jsonl': Buffer.concat([table(...rows), Buffer.from('{broken\n'), table(good)]),
    });
    const body = (await run(api, file)).body;
    expect(body.counts.images).toBe(1);
    expect(body.skipped.invalid_row).toBe(6);
  });

  it('skips a row nested deeper than any of ours, and brings in the rest', async () => {
    const data = png();
    const other = png([9, 9, 9]);
    const [good, deep] = [imageRow(data), imageRow(other, { ai_score_details: 'DEEP' })];
    const nested = '['.repeat(3000) + ']'.repeat(3000);
    const file = await build(path.join(out, 'deep.imageprep'), {
      [`files/images/${good.id}`]: data,
      [`files/images/${deep.id}`]: other,
      'tables/images.jsonl': Buffer.from(
        table(deep, good)
          .toString()
          .replace('"DEEP"', () => nested),
      ),
    });
    const r = await run(api, file);
    expect(r.status).toBe(200);
    expect(r.body.counts.images).toBe(1);
    expect(r.body.skipped.invalid_row).toBe(1);
  });

  it('handles rows that name other rows unsafely', async () => {
    const data = png();
    const image = imageRow(data, {
      folder_id: 'missing',
      tags: [1, 2, 'x'],
      created_at: 'garbage',
      ai_detection_score: 5,
    });
    const outData = png([3, 3, 3]);
    const goodOut = {
      id: randomUUID(),
      sha256: sha256(outData),
      kind: 'variant',
      source_id: image.id,
      job_id: 'gone',
      quality: 500,
      ai_score_details: 'x',
    };
    const badKind = { ...goodOut, id: randomUUID(), kind: 'evil' };
    const textOut = { ...goodOut, id: randomUUID(), sha256: sha256('GIF89a') };
    const orphan = { ...goodOut, id: randomUUID(), source_id: 'nobody' };
    const file = await build(path.join(out, 'a.imageprep'), {
      [`files/images/${image.id}`]: data,
      [`files/outputs/${goodOut.id}`]: outData,
      [`files/outputs/${badKind.id}`]: outData,
      [`files/outputs/${textOut.id}`]: 'GIF89a',
      'tables/images.jsonl': table(image),
      'tables/outputs.jsonl': table(goodOut, badKind, textOut, orphan, { id: 'x' }),
      'tables/history.jsonl': table(
        { id: '1', image_id: image.id, operation: '', status: 'success' },
        { id: '2', image_id: image.id, operation: 'x', status: 'weird' },
        {
          id: '3',
          image_id: image.id,
          operation: 'ok',
          status: 'success',
          duration_ms: -4,
          parameters: 5,
          output_id: 'elsewhere',
        },
        { id: '4', image_id: 'someone-else', operation: 'ok', status: 'success' },
      ),
      'tables/batch_images.jsonl': table({ id: 1, batch_id: 'b', image_id: image.id, order: -1 }),
      'tables/jobs.jsonl': table({ id: 'gone', status: 'running', total_images: -1 }),
    });
    const body = (await run(api, file)).body;
    const stored = await api.deps.db
      .selectFrom('images_image')
      .selectAll()
      .executeTakeFirstOrThrow();
    expect([stored.ai_detection_score, stored.folder_id]).toEqual([null, null]);
    expect(await api.deps.db.selectFrom('images_image_tags').select('tag_id').execute()).toEqual(
      [],
    );
    expect(body.counts.outputs).toBe(1);
    expect(body.counts.history).toBe(1);
    expect(
      (
        await api.deps.db
          .selectFrom('images_outputimage')
          .select('quality')
          .executeTakeFirstOrThrow()
      ).quality,
    ).toBeNull();
    expect(
      (
        await api.deps.db
          .selectFrom('processing_processinghistory')
          .select('duration_ms')
          .executeTakeFirstOrThrow()
      ).duration_ms,
    ).toBeNull();
    expect(body.skipped.invalid_row).toBeGreaterThanOrEqual(4);
    expect(body.skipped.unsupported_type).toBe(1);
  });

  it.each([
    ['tags', { id: [], name: 't' }],
    ['folders', { id: 'f1', name: 'A', parent_id: [] }],
    ['folders', { id: [], name: 'A' }],
    ['presets', { id: [], options: { name: 'P' } }],
    ['batches', { id: [], name: 'B' }],
    ['images', { id: [], sha256: '0'.repeat(64), filename: 'a.png' }],
    ['jobs', { id: [], status: 'completed' }],
    ['jobs', { id: 'j1', status: [], preset_id: [], batch_id: [] }],
    ['outputs', { id: [], kind: 'variant', source_id: [] }],
    ['outputs', { id: 'SELF', kind: 'variant', source_id: 'IMAGE', job_id: [] }],
    ['history', { id: 'h', image_id: [], job_id: [], output_id: [], operation: 'x' }],
    [
      'history',
      { id: 'h', image_id: 'IMAGE', job_id: {}, output_id: {}, operation: 'x', status: [] },
    ],
    ['batch_images', { id: 'bi', batch_id: [], image_id: [], order: 1 }],
  ])('a list or object where an id belongs is a skipped row (%s)', async (name, row) => {
    const data = png();
    const image = imageRow(data, { folder_id: [] });
    const outData = png([2, 2, 2]);
    const output = { id: randomUUID(), sha256: sha256(outData), kind: 'variant' };
    const resolved = Object.fromEntries(
      Object.entries(row).map(([k, v]) => [
        k,
        v === 'IMAGE' ? image.id : v === 'SELF' ? output.id : v,
      ]),
    );
    const entries: Record<string, Buffer | string> = {
      [`files/images/${image.id}`]: data,
      [`files/outputs/${output.id}`]: outData,
      'tables/images.jsonl': table(image),
      'tables/outputs.jsonl': table({ ...output, source_id: image.id, job_id: 'j1' }),
      'tables/jobs.jsonl': table({
        id: 'j1',
        status: 'completed',
        total_images: 1,
        completed_images: 1,
        failed_images: 0,
      }),
    };
    const key = `tables/${name}.jsonl`;
    entries[key] = ['outputs', 'images', 'jobs'].includes(name)
      ? Buffer.concat([Buffer.from(entries[key] as Buffer), table(resolved)])
      : table(resolved);
    const r = await run(api, await build(path.join(out, 'a.imageprep'), entries));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(
      (await api.deps.db.selectFrom('images_image').select('folder_id').executeTakeFirstOrThrow())
        .folder_id,
    ).toBeNull();
  });

  it('imports jobs, presets, batches and folders from a bundle', async () => {
    const presets: PresetPort = {
      exportOptions: (row) => ({ name: row.name }),
      importOptions: async (_org, options) => {
        const name = options.name;
        if (name === 'P') return { id: 'a'.repeat(32) };
        return { code: name === 'Stamped' ? 'stamp_skipped' : 'invalid_preset' };
      },
    };
    await api.close();
    api = await makeLibraryApp({ api: { presets } });
    // the preset port is a double: the row its id names, as the real one would leave it (empty everywhere)
    const { rows: columns } = await sql<{ name: string; type: string; notnull: number }>`
      pragma table_info(processing_processingpreset)`.execute(api.deps.db);
    const empty = Object.fromEntries(
      columns.filter((c) => c.notnull).map((c) => [c.name, /char|text/.test(c.type) ? '{}' : 0]),
    );
    await api.deps.db
      .insertInto('processing_processingpreset')
      .values({ ...empty, id: 'a'.repeat(32), organization_id: 1 } as never)
      .execute();
    const data = png();
    const image = imageRow(data);
    const job = {
      id: 'j1',
      status: 'running',
      total_images: 2,
      completed_images: 1,
      failed_images: 0,
      name: 'J',
      preset_id: 'p1',
      batch_id: 'b1',
      options_snapshot: 5,
      error_summary: 'x',
      started_at: '2024-01-01T00:00:00Z',
      created_at: '2024-01-02T00:00:00Z',
    };
    const outData = png([1, 1, 1]);
    const output = {
      id: randomUUID(),
      sha256: sha256(outData),
      kind: 'thumbnail',
      source_id: image.id,
      job_id: 'j1',
    };
    const entries: Record<string, Buffer | string> = {
      [`files/images/${image.id}`]: data,
      [`files/outputs/${output.id}`]: outData,
      'tables/images.jsonl': table(image),
      'tables/outputs.jsonl': table(output),
      'tables/jobs.jsonl': table(job, { ...job, id: 'j2', total_images: 'x' }),
      'tables/presets.jsonl': table(
        { id: 'p1', options: { name: 'P' } },
        { id: 'p2', options: { name: 'Bad' } },
        { id: 'p3', options: { name: 'Stamped' } },
        { id: 'p4', options: 'x' },
      ),
      'tables/batches.jsonl': table(
        { id: 'b1', name: 'B', description: 'd', created_at: '2024-01-02T00:00:00Z' },
        { id: 'b2', name: '' },
      ),
      'tables/folders.jsonl': table(
        { id: 'f1', name: 'A', parent_id: null },
        { id: 'f2', name: 'B', parent_id: 'f1' },
        { id: 'f3', name: 'Loop1', parent_id: 'f4' },
        { id: 'f4', name: 'Loop2', parent_id: 'f3' },
        { id: 'f5', name: '', parent_id: null },
        { id: 6, name: 'x' },
      ),
      'tables/tags.jsonl': table({ id: 1, name: 't', color: 'bad' }, { id: 2, name: '' }),
    };
    const file = await build(path.join(out, 'a.imageprep'), entries);
    const r = await run(api, file);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const jobRow = await api.deps.db
      .selectFrom('processing_processingjob')
      .selectAll()
      .executeTakeFirstOrThrow();
    expect(jobRow).toMatchObject({
      status: 'cancelled',
      options_snapshot: '{}',
      error_summary: '[]',
    });
    expect(jobRow.created_at.startsWith('2024-01-02')).toBe(true);
    expect(jobRow.preset_id).toBe('a'.repeat(32));
    expect(
      (await api.deps.db.selectFrom('batches_batch').select('name').executeTakeFirstOrThrow()).name,
    ).toBe('B');
    expect(await count('images_folder')).toBe(2);
    expect(
      (await api.deps.db.selectFrom('images_tag').select('color').executeTakeFirstOrThrow()).color,
    ).toBe('#6B7280');
    expect(r.body.counts).toMatchObject({ jobs: 1, presets: 1, batches: 1, folders: 2, tags: 1 });
    expect(r.body.skipped).toMatchObject({ invalid_preset: 1, stamp_skipped: 1 });
    await run(api, await build(path.join(out, 'b.imageprep'), entries));
    expect(await count('batches_batch')).toBe(1);
  });

  it('a job keeps nothing of a preset that was deleted while the import ran', async () => {
    // the port answers with an id whose row has gone by the time the job is written
    const presets: PresetPort = {
      exportOptions: (row) => ({ name: row.name }),
      importOptions: async () => ({ id: 'a'.repeat(32) }),
    };
    await api.close();
    api = await makeLibraryApp({ api: { presets } });
    const data = png();
    const image = imageRow(data);
    const file = await build(path.join(out, 'gone.imageprep'), {
      [`files/images/${image.id}`]: data,
      'tables/images.jsonl': table(image),
      'tables/presets.jsonl': table({ id: 'p1', options: { name: 'P' } }),
      'tables/jobs.jsonl': table({
        id: 'j1',
        status: 'completed',
        total_images: 1,
        completed_images: 1,
        failed_images: 0,
        preset_id: 'p1',
      }),
      'tables/history.jsonl': table({
        id: 'h1',
        image_id: image.id,
        job_id: 'j1',
        operation: 'resize',
        status: 'success',
      }),
    });
    const r = await run(api, file);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.counts).toMatchObject({ jobs: 1, history: 1 });
    const job = await api.deps.db
      .selectFrom('processing_processingjob')
      .select('preset_id')
      .executeTakeFirstOrThrow();
    expect(job.preset_id).toBeNull();
  });

  it('folders: parents first in one pass; a chain past the depth limit and too many rows are refused', async () => {
    const chain = Array.from({ length: MAX_FOLDER_DEPTH + 3 }, (_, i) => ({
      id: `c${i}`,
      name: `L${i}`,
      parent_id: i === 0 ? null : `c${i - 1}`,
    }));
    // a nameless folder takes its subtree with it; a parent that is not in the bundle is a skipped row
    const rest = [
      { id: 'n0', name: '', parent_id: null },
      { id: 'n1', name: 'under nameless', parent_id: 'n0' },
      { id: 'o1', name: 'orphan', parent_id: 'nowhere' },
    ];
    const deep = await run(
      api,
      await build(path.join(out, 'deep.imageprep'), {
        'tables/folders.jsonl': table(...[...chain].reverse(), ...rest),
      }),
    );
    expect(deep.status, JSON.stringify(deep.body)).toBe(200);
    expect(deep.body.counts.folders).toBe(MAX_FOLDER_DEPTH);
    expect(deep.body.skipped.invalid_row).toBe(3 + 3);
    expect(await count('images_folder')).toBe(MAX_FOLDER_DEPTH);

    const many = Array.from({ length: MAX_FOLDERS + 1 }, (_, i) => ({ id: `m${i}`, name: 'x' }));
    const tooMany = await run(
      api,
      await build(path.join(out, 'many.imageprep'), { 'tables/folders.jsonl': table(...many) }),
    );
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.code).toBe('invalid_archive');
  });

  it('refuses a folder table at row 100,001 and reads no further', async () => {
    let read = 0;
    const reader = {
      async *openEntry() {
        for (let i = 0; i < MAX_FOLDERS + 50; i += 1) {
          read += 1;
          yield Buffer.from(`{"id":"m${i}"}\n`);
        }
      },
    } as unknown as Parameters<typeof collectRows>[0];
    const entries = new Map([['tables/folders.jsonl', {}]]) as unknown as Parameters<
      typeof collectRows
    >[1];
    await expect(collectRows(reader, entries, 'folders', MAX_FOLDERS)).rejects.toMatchObject({
      code: 'invalid_archive',
    });
    expect(read).toBe(MAX_FOLDERS + 1);
  });

  it('without a preset port every preset row is invalid_preset, and export writes none', async () => {
    const file = await build(path.join(out, 'a.imageprep'), {
      'tables/presets.jsonl': table({ id: 'p1', options: { name: 'P' } }),
    });
    expect((await run(api, file)).body.skipped).toEqual({ invalid_preset: 1 });
    const exported = await run(api, path.join(out, 'e.imageprep'), EXPORT);
    expect(exported.body.counts.presets).toBe(0);
  });
});

describe('what a bundle must not lose', () => {
  const fresh = async (run_: (other: TestApi) => Promise<void>) => {
    const other = await makeLibraryApp();
    try {
      await run_(other);
    } finally {
      await other.close();
    }
  };
  /** Exports the populated library after putting `bytes` in place of its one output. */
  async function exportWithOutput(bytes: Buffer): Promise<string> {
    await populate(api);
    const { file } = await api.deps.db
      .selectFrom('images_outputimage')
      .select('file')
      .executeTakeFirstOrThrow();
    await api.lib.put(file, bytes);
    await api.deps.db.updateTable('images_outputimage').set({ file_size: bytes.length }).execute();
    const bundle = path.join(out, `${randomUUID()}.imageprep`);
    expect((await run(api, bundle, EXPORT)).status).toBe(200);
    return bundle;
  }
  /** A TIFF header whose directory, and so its size, comes after `padding` bytes. */
  function tiffWithLateDirectory(padding: number): Buffer {
    const out_ = Buffer.alloc(8 + padding + 2 + 2 * 12 + 4);
    out_.write('II*\0', 0, 'latin1');
    out_.writeUInt32LE(8 + padding, 4);
    let at = 8 + padding;
    out_.writeUInt16LE(2, at);
    for (const [n, [tag, value]] of [
      [256, 20],
      [257, 10],
    ].entries()) {
      at = 8 + padding + 2 + n * 12;
      out_.writeUInt16LE(tag!, at);
      out_.writeUInt16LE(3, at + 2);
      out_.writeUInt32LE(1, at + 4);
      out_.writeUInt16LE(value!, at + 8);
    }
    return out_;
  }

  it.each([
    ['a 60 MB PNG', Buffer.concat([png([4, 4, 4], 20, 10), Buffer.alloc(60 * 1024 * 1024, 1)])],
    ['a TIFF whose directory is past the first 16 MiB', tiffWithLateDirectory(17 * 1024 * 1024)],
  ])(
    'an output that is %s round-trips',
    async (_name, bytes) => {
      const bundle = await exportWithOutput(bytes);
      await fresh(async (other) => {
        const imported = await run(other, bundle);
        expect(imported.body.skipped).toEqual({});
        expect(imported.body.counts.outputs).toBe(1);
        const output = await other.deps.db
          .selectFrom('images_outputimage')
          .selectAll()
          .executeTakeFirstOrThrow();
        expect(output).toMatchObject({ width: 20, height: 10, file_size: bytes.length });
        expect((await other.lib.stat(output.file))!.size).toBe(bytes.length);
        expect((await readdir(path.join(other.dir, 'tmp'))).length).toBe(0);
      });
    },
    60_000, // tens of megabytes hashed several times, under coverage
  );

  it('an output past what the largest picture can weigh is refused', async () => {
    const bundle = await exportWithOutput(
      Buffer.concat([png([4, 4, 4], 20, 10), Buffer.alloc(2 * 1024 * 1024)]),
    );
    const other = await makeLibraryApp({ api: { limits: { maxPixels: 2000 } } });
    try {
      expect((await run(other, bundle)).body.skipped).toEqual({ file_too_large: 1 });
    } finally {
      await other.close();
    }
  });

  const rows = () =>
    api.deps.db
      .selectFrom('images_image')
      .select(['id', 'is_deleted', 'deleted_at', 'file'])
      .where('content_hash', '=', sha256(png([1, 2, 3])))
      .execute();
  const softDelete = (id: string, at: Date) =>
    api.deps.db
      .updateTable('images_image')
      .set({ is_deleted: 1, deleted_at: toDbDate(at) })
      .where('id', '=', id)
      .execute();

  it('importing over a picture deleted since brings it back', async () => {
    const ids = await populate(api);
    const bundle = path.join(out, 'lib.imageprep');
    await run(api, bundle, EXPORT);
    await softDelete(ids.one, api.deps.clock.now());
    const again = await run(api, bundle);
    expect(again.body).toMatchObject({ counts: { images: 1, outputs: 0 }, duplicates: 1 });
    expect(await rows()).toEqual([
      { id: ids.one, is_deleted: 0, deleted_at: null, file: expect.any(String) },
    ]);
  });

  it.each(['past its 30 days', 'whose file is gone'])(
    'a deleted picture %s is brought in anew',
    async (which) => {
      const ids = await populate(api);
      const bundle = path.join(out, 'lib.imageprep');
      await run(api, bundle, EXPORT);
      const [row] = await rows();
      const now = api.deps.clock.now();
      if (which === 'whose file is gone') {
        await softDelete(ids.one, now);
        await api.lib.delete(row!.file);
      } else {
        await softDelete(ids.one, new Date(now.getTime() - 31 * 24 * 3600 * 1000));
      }
      // its outputs and history ids are taken by the old rows, which belong to another picture
      const linked = (image: string) =>
        Promise.all([
          api.deps.db
            .selectFrom('images_outputimage')
            .select(['id', 'file'])
            .where('source_id', '=', image)
            .where('kind', '=', 'variant')
            .execute(),
          api.deps.db
            .selectFrom('processing_processinghistory')
            .select(['id', 'output_id'])
            .where('image_id', '=', image)
            .execute(),
        ]);
      const [hadOutputs, hadHistory] = await linked(ids.one);
      expect([hadOutputs.length, hadHistory.length]).toEqual([1, 1]);
      expect((await run(api, bundle)).body.counts).toMatchObject({
        images: 1,
        outputs: 1,
        history: 1,
      });
      const after = await rows();
      expect(after).toHaveLength(2);
      const back = after.find((r) => r.id !== ids.one)!;
      expect(back.is_deleted).toBe(0);
      expect(await api.lib.exists(back.file)).toBe(true);
      const [outputs, history] = await linked(back.id);
      expect([outputs.length, history.length]).toEqual([1, 1]);
      expect(history[0]!.output_id).toBe(outputs[0]!.id);
      expect(outputs[0]!.id).not.toBe(hadOutputs[0]!.id);
      expect(await api.lib.exists(outputs[0]!.file)).toBe(true);
      expect(await linked(ids.one)).toEqual([hadOutputs, hadHistory]); // the old rows are as they were
    },
  );

  it('a file of a module’s kind that was renamed without its extension is still of that kind', async () => {
    await api.close();
    api = await makeLibraryApp({ parts: [sketches()] });
    const source = await writeTemp(path.join(out, 'in'), 'draft.skt', sketch());
    await api.json({
      method: 'POST',
      url: '/api/v1/images/import/',
      main: true,
      payload: { paths: [source] },
    });
    await api.deps.db.updateTable('images_image').set({ filename: 'holiday' }).execute();
    const bundle = path.join(out, 'sketch.imageprep');
    await run(api, bundle, EXPORT);
    const other = await makeLibraryApp({ parts: [sketches()] });
    try {
      expect((await run(other, bundle)).body).toMatchObject({ counts: { images: 1 }, skipped: {} });
      const image = await other.deps.db
        .selectFrom('images_image')
        .selectAll()
        .executeTakeFirstOrThrow();
      expect(image).toMatchObject({ filename: 'holiday', content_type: 'image/x-sketch' });
      expect(image.file.endsWith('/draft.skt')).toBe(true);
    } finally {
      await other.close();
    }
  });

  it('a module’s kind is held to its first bytes, its own limit and its module’s refusal', async () => {
    await api.close();
    let refuse = false;
    api = await makeLibraryApp({
      parts: [
        sketches({
          matches(name, head) {
            if (refuse) throw new HttpError(409, 'sketch_refused', 'No sketches.');
            return sketchKind().matches(name, head);
          },
        }),
      ],
    });
    const one = async (data: Buffer, row: Record<string, unknown> = { filename: 'draft.skt' }) =>
      (await importOne(imageRow(data, row), data)).body.skipped;
    expect(await one(sketch(400, 'SKT2'))).toEqual({ sketch_mismatch: 1 });
    expect(await one(png())).toEqual({ sketch_mismatch: 1 });
    expect(await one(sketch(4001))).toEqual({ file_too_large: 1 });
    refuse = true;
    expect(await one(sketch())).toEqual({ sketch_refused: 1 });
    expect(await count('images_image')).toBe(0);
    refuse = false;
    expect(await one(sketch())).toEqual({});
  });

  it('the stored name is made safe and gives the size limit', async () => {
    await api.close();
    api = await makeLibraryApp({ parts: [sketches()], api: { limits: { maxFileSize: 100 } } });
    const data = sketch();
    const r = await importOne(imageRow(data, { filename: 'x', stored_name: '../../up.skt' }), data);
    expect(r.body.counts.images).toBe(1);
    const image = await api.deps.db
      .selectFrom('images_image')
      .select(['file', 'id'])
      .executeTakeFirstOrThrow();
    expect(image.file.split('/')).toHaveLength(3);
    expect(image.file.endsWith('up.skt')).toBe(true);
  });

  it('names of tags, folders and batches lose control and bidi characters', async () => {
    const hidden = String.fromCodePoint(0x202e, 0x07);
    const file = await build(path.join(out, 'names.imageprep'), {
      'tables/tags.jsonl': table({ id: 1, name: `ta${hidden}g` }, { id: 2, name: hidden }),
      'tables/folders.jsonl': table({ id: 'f', name: `fol${hidden}der`, parent_id: null }),
      'tables/batches.jsonl': table({ id: 'b', name: `bat${hidden}ch` }),
    });
    expect((await run(api, file)).body.skipped).toEqual({ invalid_row: 1 });
    const names = async (t: 'images_tag' | 'images_folder' | 'batches_batch') =>
      (await api.deps.db.selectFrom(t).select('name').execute()).map((r) => r.name);
    expect(await names('images_tag')).toEqual(['tag']);
    expect(await names('images_folder')).toEqual(['folder']);
    expect(await names('batches_batch')).toEqual(['batch']);
  });
});
