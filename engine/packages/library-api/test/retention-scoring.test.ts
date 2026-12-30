// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies in tests are untyped JSON */
// Retention and the score routes (the scorer is the `scoring` package's), plus the small files: a name's ending, safety
// numbers, pagination cursors, probe headers. What a module's rows add to the purge: `parts.test.ts`.
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RETENTION_MS, cutoff, expiredOrganizations, purgeDeleted } from '../src/index.js';
import { ROW_CHUNK, orgPrefix } from '../src/retention.js';
import { decodeCursor, encodeCursor } from '../src/pagination.js';
import { extensionOf, kindOf } from '../src/kinds.js';
import {
  DEFAULT_LIMITS,
  ImageSafetyError,
  formatFixed,
  validateFileSize,
  validateImageDimensions,
} from '../src/safety.js';
import { headerProbe, ProbeRefusal } from '../src/probe.js';
import { storedUploadName, duplicateName, sniffType } from '../src/ingest.js';
import { createContext } from '../src/index.js';
import { makeLibraryApp, png, type TestApi } from './helpers.js';
import { addImage } from './add-image.js';

let api: TestApi;
const DAY = 24 * 3600 * 1000;
beforeAll(async () => {
  api = await makeLibraryApp();
});
afterAll(() => api.close());

const ctxOf = (a: TestApi) => createContext(a.deps, { files: a.lib, probe: headerProbe });

describe('retention', () => {
  it('purges what was deleted 30 days ago or more, with outputs, links and files; keeps the rest', async () => {
    const ctx = ctxOf(api);
    const { db } = api.deps;
    const old = (await addImage(api, 'old.png', png([1, 1, 1]))).body.id as string;
    const fresh = (await addImage(api, 'fresh.png', png([2, 2, 2]))).body.id as string;
    const live = (await addImage(api, 'live.png', png([3, 3, 3]))).body.id as string;
    const hex = (id: string) => id.replaceAll('-', '');
    const now = api.deps.clock.now();
    const stamp = (ms: number) =>
      new Date(now.getTime() - ms).toISOString().slice(0, 23).replace('T', ' ') + '000';
    await db
      .updateTable('images_image')
      .set({ is_deleted: 1, deleted_at: stamp(31 * DAY) })
      .where('id', '=', hex(old))
      .execute();
    await db
      .updateTable('images_image')
      .set({ is_deleted: 1, deleted_at: stamp(5 * DAY) })
      .where('id', '=', hex(fresh))
      .execute();
    const key = (
      await db
        .selectFrom('images_image')
        .select('file')
        .where('id', '=', hex(old))
        .executeTakeFirstOrThrow()
    ).file;
    await api.lib.put(`1/outputs/${old}/o.webp`, Buffer.from('o'));
    await db
      .insertInto('images_outputimage')
      .values({
        id: 'b'.repeat(32),
        kind: 'variant',
        file: `1/outputs/${old}/o.webp`,
        preset_label: 'x',
        format: 'webp',
        width: 1,
        height: 1,
        file_size: 1,
        quality: null,
        ai_detection_score: null,
        ai_detection_engine: '',
        ai_score_details: '[]',
        quality_metrics: '{}',
        exif_data: '{}',
        created_at: '2026-01-01 00:00:00.000000',
        job_id: null,
        source_id: hex(old),
      })
      .execute();
    await db
      .insertInto('processing_processinghistory')
      .values({
        id: 'c'.repeat(32),
        operation: 'resize',
        parameters: '{}',
        status: 'success',
        error_message: '',
        duration_ms: 1,
        created_at: '2026-01-01 00:00:00.000000',
        image_id: hex(old),
        output_id: 'b'.repeat(32),
        job_id: null,
      })
      .execute();
    const batch = {
      id: 'd'.repeat(32),
      name: 'B',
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
        {
          order: 0,
          added_at: '2026-01-01 00:00:00.000000',
          batch_id: batch.id,
          image_id: hex(old),
        },
        {
          order: 1,
          added_at: '2026-01-01 00:00:00.000000',
          batch_id: batch.id,
          image_id: hex(live),
        },
      ])
      .execute();
    expect(await expiredOrganizations(ctx)).toEqual([1]);
    const result = await purgeDeleted(ctx, 1);
    expect(result).toEqual({
      organization_id: 1,
      images: 1,
      outputs: 1,
      more: {},
      objects: 2,
      held: 0,
      done: true,
    });
    expect(await api.lib.exists(key)).toBe(false);
    const left = (await db.selectFrom('images_image').select('id').execute()).map((r) => r.id);
    expect(left).toContain(hex(fresh));
    expect(left).toContain(hex(live));
    expect(left).not.toContain(hex(old));
    expect(await db.selectFrom('processing_processinghistory').select('id').execute()).toHaveLength(
      0,
    );
    expect(
      (
        await db
          .selectFrom('batches_batch')
          .select('image_count')
          .where('id', '=', batch.id)
          .executeTakeFirstOrThrow()
      ).image_count,
    ).toBe(1);
    expect(await expiredOrganizations(ctx)).toEqual([]);
    expect(cutoff(new Date(RETENTION_MS + 1000))).toBe('1970-01-01 00:00:01.000000');
  });

  it('leaves keys outside the organization prefix and holds a row whose file cannot be deleted', async () => {
    const ctx = ctxOf(api);
    const { db } = api.deps;
    const id = (await addImage(api, 'held.png', png([6, 6, 6]))).body.id as string;
    const strange = (await addImage(api, 'strange.png', png([7, 7, 7]))).body.id as string;
    const gone =
      new Date(api.deps.clock.now().getTime() - 40 * DAY)
        .toISOString()
        .slice(0, 23)
        .replace('T', ' ') + '000';
    await db
      .updateTable('images_image')
      .set({ is_deleted: 1, deleted_at: gone })
      .where(
        'id',
        'in',
        [id, strange].map((i) => i.replaceAll('-', '')),
      )
      .execute();
    await db
      .updateTable('images_image')
      .set({ file: '10/elsewhere/x.png' })
      .where('id', '=', strange.replaceAll('-', ''))
      .execute();
    const realDelete = ctx.files.delete.bind(ctx.files);
    ctx.files.delete = async (key: string) => {
      if (key.includes(id)) throw Object.assign(new Error('EBUSY'), { name: 'EBUSY' });
      return realDelete(key);
    };
    const r = await purgeDeleted(ctx, 1);
    expect(r.held).toBe(1);
    expect(r.images).toBe(1);
    expect(api.lines.some((l) => l.includes('outside its prefix'))).toBe(true);
    ctx.files.delete = realDelete;
    expect((await purgeDeleted(ctx, 1)).images).toBe(1);
  });

  it('stops when the time budget says so and the caller runs it again; refuses a bad organization id', async () => {
    const ctx = ctxOf(api);
    const { db } = api.deps;
    const stamp =
      new Date(api.deps.clock.now().getTime() - 40 * DAY)
        .toISOString()
        .slice(0, 23)
        .replace('T', ' ') + '000';
    // one picture more than a step takes
    await sql`
      with recursive n (i) as (select 1 union all select i + 1 from n where i <= ${ROW_CHUNK})
      insert into images_image (id, file, filename, content_type, file_size, content_hash, ai_detection_engine,
        ai_score_details, exif_data, notes, is_deleted, deleted_at, created_at, organization_id)
      select printf('%032x', i), '1/many/' || i || '.png', 'many.png', 'image/png', 1, '', '', '[]', '{}', '', 1,
        ${stamp}, ${stamp}, 1 from n`.execute(db);
    // a clock that jumps a minute at each reading: the second step does not fit
    let t = 0;
    const r = await purgeDeleted(ctx, 1, { deadlineMs: 1000, clock: () => (t += 60_000) });
    expect([r.images, r.done]).toEqual([ROW_CHUNK, false]);
    const rest = await purgeDeleted(ctx, 1);
    expect([rest.images, rest.done]).toEqual([1, true]);
    expect(() => orgPrefix(0)).toThrow();
    expect(() => orgPrefix(1.5)).toThrow();
    expect(orgPrefix(10)).toBe('10/');
    await expect(purgeDeleted(ctx, -1)).rejects.toThrow();
  });
});

describe('the score routes', () => {
  it('answers 500 without a scorer, and with one stores the result', async () => {
    const scored = await makeLibraryApp({
      api: {
        scoring: {
          engineName: 'test-engine',
          score: async () => ({ score: 0.25, tests: [{ key: 'k' }] }),
        },
      },
    });
    const id = (await addImage(scored, 's.png', png())).body.id as string;
    const r = await scored.json<any>({ method: 'POST', url: `/api/v1/images/${id}/score/` });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ score: 0.25, engine: 'test-engine', tests: [{ key: 'k' }] });
    expect(r.body.updated_at).toMatch(/\+00:00$/);
    const detail = (await scored.json<any>({ method: 'GET', url: `/api/v1/images/${id}/` })).body;
    expect(detail).toMatchObject({
      ai_detection_score: 0.25,
      ai_detection_engine: 'test-engine',
      ai_score_details: [{ key: 'k' }],
    });
    await scored.close();

    const plain = (await addImage(api, 'p.png', png([40, 40, 40]))).body.id as string;
    expect((await api.json({ method: 'POST', url: `/api/v1/images/${plain}/score/` })).status).toBe(
      500,
    );
  });

  it.each([
    ['parse_budget', 400],
    ['parse_failed', 413],
    ['insufficient_space', 507],
  ] as const)(
    'answers a parse that ends as %s with %i and scores nothing',
    async (code, status) => {
      let scored = 0;
      const app = await makeLibraryApp({
        api: {
          probe: {
            parse: headerProbe.parse,
            headerSize: async () => {
              throw new ImageSafetyError(code, 'the parse said no');
            },
          },
          scoring: {
            engineName: 'test-engine',
            score: async () => {
              scored += 1;
              return { score: 1, tests: [] };
            },
          },
        },
      });
      const id = (await addImage(app, 's.png', png())).body.id as string;
      const r = await app.json<any>({ method: 'POST', url: `/api/v1/images/${id}/score/` });
      expect([r.status, r.body.code, r.body.detail]).toEqual([status, code, 'the parse said no']);
      expect(scored).toBe(0);
      await app.close();
    },
  );

  it('says so when the parse found the disk full, and keeps no image', async () => {
    const app = await makeLibraryApp({
      api: {
        probe: {
          headerSize: headerProbe.headerSize,
          parse: async () => {
            throw new ImageSafetyError('insufficient_space', 'There is not enough free space.');
          },
        },
      },
    });
    const r = await addImage(app, 'full.png', png());
    expect(r.body.code).toBe('insufficient_space');
    expect((await app.json<any>({ method: 'GET', url: '/api/v1/images/' })).body.results).toEqual(
      [],
    );
    await app.close();
  });

  it('refuses a big file, a big picture, and a failing scorer; 404 for another image', async () => {
    const app = await makeLibraryApp({
      api: {
        limits: { syncScoreMaxPixels: 100 },
        scoring: {
          engineName: 'e',
          score: async () => {
            throw new Error('boom');
          },
        },
      },
    });
    const big = (await addImage(app, 'big.png', png([1, 2, 3], 20, 20))).body.id;
    const bigR = await app.json<any>({ method: 'POST', url: `/api/v1/images/${big}/score/` });
    expect(bigR.status).toBe(413);
    expect(bigR.body.detail).toContain('20x20, more than 100 pixels');
    await app.deps.db
      .updateTable('images_image')
      .set({ file_size: 30 * 1024 * 1024 })
      .where('id', '=', big.replaceAll('-', ''))
      .execute();
    expect(
      (await app.json<any>({ method: 'POST', url: `/api/v1/images/${big}/score/` })).body.detail,
    ).toContain('too large for interactive');
    const small = (await addImage(app, 'small.png', png([9, 9, 9], 5, 5))).body.id;
    expect(
      (await app.json<any>({ method: 'POST', url: `/api/v1/images/${small}/score/` })).body.detail,
    ).toBe('Scoring failed.');
    await app.deps.db
      .updateTable('images_image')
      .set({ file: '1/missing/x.png' })
      .where('id', '=', small.replaceAll('-', ''))
      .execute();
    expect((await app.json({ method: 'POST', url: `/api/v1/images/${small}/score/` })).status).toBe(
      500,
    );
    expect(
      (
        await app.json({
          method: 'POST',
          url: '/api/v1/images/99999999-9999-4999-8999-999999999999/score/',
        })
      ).status,
    ).toBe(404);
    await app.close();
  });

  it('queues the batch task and 404s an unknown batch', async () => {
    const queued: unknown[][] = [];
    const local = await makeLibraryApp();
    local.deps.jobs.enqueue = async (name: string, args: unknown) => {
      queued.push([name, args]);
      return 'q';
    };
    await local.deps.db
      .insertInto('batches_batch')
      .values({
        id: '5'.repeat(32),
        name: 'B',
        description: '',
        image_count: 0,
        created_at: '2026-01-01 00:00:00.000000',
        updated_at: '2026-01-01 00:00:00.000000',
        created_by_id: 1,
        organization_id: 1,
      })
      .execute();
    const r = await local.json<any>({
      method: 'POST',
      url: `/api/v1/batches/${'5'.repeat(8)}-5555-5555-5555-${'5'.repeat(12)}/score/`,
    });
    expect(r.status).toBe(202);
    expect(r.body).toEqual({
      detail: 'Batch scoring task dispatched.',
      batch_id: '55555555-5555-5555-5555-555555555555',
    });
    expect(queued).toEqual([['images.score_batch', ['55555555-5555-5555-5555-555555555555', '1']]]);
    expect(
      (
        await local.json({
          method: 'POST',
          url: '/api/v1/batches/99999999-9999-4999-8999-999999999999/score/',
        })
      ).status,
    ).toBe(404);
    await local.close();
  });
});

describe('small files', () => {
  it('the ending of a name, and the kind it is of', () => {
    expect(extensionOf('a.b.SKT')).toBe('.skt');
    expect(extensionOf('.skt')).toBe('');
    expect(extensionOf('..skt')).toBe('');
    expect(extensionOf('dir.x/name')).toBe('');
    expect(extensionOf('dir.x\\name')).toBe('');
    const kinds = [{ extensions: new Set(['.skt']) }, { extensions: new Set(['.sk2', '.sk3']) }];
    expect(kindOf(kinds, 'x.SK3')).toBe(kinds[1]);
    expect(kindOf(kinds, '1/skt/x.skt')).toBe(kinds[0]);
    expect(kindOf(kinds, 'x.jpg')).toBeUndefined();
    expect(kindOf([], 'x.skt')).toBeUndefined();
  });

  it('limits and the number format', () => {
    expect(() => validateImageDimensions(0, 5, DEFAULT_LIMITS)).toThrow(ImageSafetyError);
    expect(() => validateImageDimensions(10001, 5, DEFAULT_LIMITS)).toThrow(
      /maximum allowed dimension of 10000px/,
    );
    expect(() => validateImageDimensions(9000, 9000, DEFAULT_LIMITS)).toThrow(
      /81,000,000 pixels \(9000x9000\).*50,000,000 pixels/,
    );
    expect(() => validateFileSize(51 * 1024 * 1024, DEFAULT_LIMITS.maxFileSize)).toThrow(
      'File size 51.0MB exceeds the maximum allowed size of 50MB.',
    );
    expect(() => validateFileSize(1, DEFAULT_LIMITS.maxFileSize)).not.toThrow();
    expect(formatFixed(0.25, 1)).toBe('0.2');
    expect(formatFixed(0.75, 1)).toBe('0.8');
    expect(formatFixed(2.5, 0)).toBe('2');
    expect(formatFixed(3.5, 0)).toBe('4');
  });

  it('cursors', () => {
    expect(decodeCursor(undefined)).toEqual({ offset: 0, reverse: false, position: null });
    const c = { offset: 5, reverse: true, position: '2026-01-01 00:00:00.000000' };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    expect(() => decodeCursor(Buffer.from('o=-1').toString('base64'))).toThrow('Invalid cursor');
    expect(decodeCursor(Buffer.from('o=999999').toString('base64')).offset).toBe(1000);
  });

  it('names and sniffing', () => {
    expect(storedUploadName(' My Photo (1).JPG ')).toBe('My_Photo_1.JPG');
    expect(storedUploadName('..')).toBeNull();
    expect(storedUploadName('***')).toBeNull();
    expect(storedUploadName('CON.png')).toBe('_CON.png');
    expect(duplicateName('photo.png')).toBe('photo (Duplicate).png');
    expect(duplicateName('.hidden')).toBe('.hidden (Duplicate)');
    expect(duplicateName('noext')).toBe('noext (Duplicate)');
    expect(sniffType(Buffer.from('BM....'))).toBeNull();
    expect(sniffType(Buffer.from('RIFF\0\0\0\0WEBPxxxx'))).toBe('image/webp');
  });

  it('the header probe refuses what is not an image, and truncated headers', async () => {
    for (const bad of [
      Buffer.from('hello'),
      png().subarray(0, 20),
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0]),
    ]) {
      await expect(headerProbe.parse(bad, DEFAULT_LIMITS)).rejects.toBeInstanceOf(ProbeRefusal);
    }
    await expect(
      headerProbe.headerSize(png([0, 0, 0], 20000, 3), DEFAULT_LIMITS),
    ).rejects.toMatchObject({ code: 'refused_before_decoding' });
    expect(await headerProbe.headerSize(png([0, 0, 0], 7, 3), DEFAULT_LIMITS)).toEqual({
      width: 7,
      height: 3,
    });
    await expect(
      headerProbe.parse(png([0, 0, 0], 20000, 20000), DEFAULT_LIMITS),
    ).rejects.toMatchObject({
      code: 'decompression_bomb',
    });
  });

  it('a failure of the queue is an error', async () => {
    const local = await makeLibraryApp();
    const calls: string[] = [];
    local.deps.jobs.enqueue = async (name: string) => {
      calls.push(name);
      throw new Error('queue down');
    };
    expect((await addImage(local, 'q.png', png())).body.code).toBe('import_failed');
    expect(calls).toEqual(['processing.generate_thumbnails']);
    await local.close();
  });
});
