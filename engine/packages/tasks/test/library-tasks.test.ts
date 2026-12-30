// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `processing.generate_thumbnails` and the daily purge (thumbnails and retention): the queue runs them, the rows are
// the app's.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { dashed, photo } from './helpers.js';
import { world, type World } from './job-world.js';

let w: World;
beforeEach(async () => {
  w = await world();
});
afterEach(async () => {
  await w.close();
});

const thumbs = (id: string) =>
  w.db
    .selectFrom('images_outputimage')
    .selectAll()
    .where('source_id', '=', id)
    .where('kind', '=', 'thumbnail')
    .orderBy('width')
    .execute();

const task = async (name: string, args: unknown[]) => {
  const id = await w.jobs.enqueue(name, args);
  await w.jobs.runPending();
  const row = await w.db
    .selectFrom('taskqueue_queuedtask')
    .select(['status', 'result'])
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  return { status: row.status, result: JSON.parse(row.result ?? 'null') };
};

describe('processing.generate_thumbnails', () => {
  it('makes the 96, 200 and 400 px WebP thumbnails, upright, as thumbnail rows with their files', async () => {
    const id = await w.addImage({ data: await photo(640, 480, 'jpeg') });
    const { result } = await task('processing.generate_thumbnails', [dashed(id), '1']);
    expect(result.status).toBe('success');
    expect(result.thumbnails).toHaveLength(3);
    const rows = await thumbs(id);
    expect(rows.map((r) => [r.width, r.height, r.format, r.quality, r.preset_label])).toEqual([
      [96, 72, 'webp', 80, 'thumbnail_96'],
      [200, 150, 'webp', 80, 'thumbnail_200'],
      [400, 300, 'webp', 80, 'thumbnail_400'],
    ]);
    for (const row of rows) {
      expect(row.job_id).toBeNull();
      expect(row.file).toMatch(
        new RegExp(`^1/outputs/${dashed(id)}/thumb_\\d+_[0-9a-f-]{36}\\.webp$`),
      );
      const bytes = await w.files.read(row.file, 10 ** 7);
      expect((await sharp(bytes).metadata()).format).toBe('webp');
      expect(bytes.length).toBe(row.file_size);
    }
  });

  it('turns a phone portrait upright and never enlarges a small image', async () => {
    const turned = await sharp(await photo(64, 48, 'jpeg'))
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const id = await w.addImage({ data: turned });
    await task('processing.generate_thumbnails', [dashed(id), '1']);
    const rows = await thumbs(id);
    // 64 x 48 stored, turned: 48 x 64, below every box
    expect(rows.map((r) => [r.width, r.height])).toEqual([
      [48, 64],
      [48, 64],
      [48, 64],
    ]);
  });

  it('is scoped to the organization, skips a deleted image, and fails a file that is not an image without throwing', async () => {
    const other = await w.addImage({ org: 2 });
    expect((await task('processing.generate_thumbnails', [dashed(other), '1'])).result).toEqual({
      status: 'failed',
      error: 'Image not found',
    });
    const gone = await w.addImage({ deleted: new Date() });
    expect((await task('processing.generate_thumbnails', [dashed(gone), '1'])).result.status).toBe(
      'failed',
    );
    expect((await task('processing.generate_thumbnails', ['nonsense', 'x'])).result.status).toBe(
      'failed',
    );
    const junk = await w.addImage({ data: Buffer.from('not an image') });
    const failed = await task('processing.generate_thumbnails', [dashed(junk), '1']);
    expect(failed.status).toBe('done');
    expect(failed.result.status).toBe('failed');
    expect(failed.result.error).toMatch(/not a valid image/);
    expect(await thumbs(junk)).toEqual([]);
    expect(await thumbs(other)).toEqual([]);
  });
});

describe('the daily purge', () => {
  const now = new Date('2026-12-01T00:00:00Z');
  beforeEach(async () => {
    await w.close();
    w = await world({ now });
  });

  it('queues one purge per organization with expired rows, and the purge removes them with their files', async () => {
    const old = await w.addImage({ deleted: new Date('2026-10-01T00:00:00Z') });
    const recent = await w.addImage({ deleted: new Date('2026-11-25T00:00:00Z') });
    const other = await w.addImage({ org: 2, deleted: new Date('2026-10-01T00:00:00Z') });
    const key = (
      await w.db
        .selectFrom('images_image')
        .select('file')
        .where('id', '=', old)
        .executeTakeFirstOrThrow()
    ).file;
    const { result } = await task('images.purge_deleted_images', []);
    expect(result).toEqual({ organizations: [1, 2] });
    const left = await w.db.selectFrom('images_image').select('id').execute();
    expect(left.map((r) => r.id)).toEqual([recent]);
    expect(await w.files.exists(key)).toBe(false);
    void other;
    const purges = await w.db
      .selectFrom('taskqueue_queuedtask')
      .select(['args', 'status'])
      .where('name', '=', 'images.purge_organization_deleted_images')
      .execute();
    expect(purges.map((p) => [JSON.parse(p.args), p.status])).toEqual([
      [[1], 'done'],
      [[2], 'done'],
    ]);
  });

  it('refuses a task for an organization that is not a positive integer', async () => {
    expect((await task('images.purge_organization_deleted_images', ['x'])).result.status).toBe(
      'failed',
    );
    expect((await task('images.purge_organization_deleted_images', [0])).result.status).toBe(
      'failed',
    );
  });
});
