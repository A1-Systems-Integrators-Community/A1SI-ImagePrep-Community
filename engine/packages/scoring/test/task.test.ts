// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  ENGINE_NAME,
  SCORE_BATCH_TASK,
  SCORE_IMAGE_TASK,
  scoreBatch,
  scoreImage,
  sharpCodec,
  type ScoreStore,
} from '../src/index.js';

const jpeg = new Uint8Array(
  readFileSync(new URL('./corpus/fixtures_exif_gps.jpg', import.meta.url)),
);

function setup(overrides: Partial<ScoreStore> = {}) {
  const saved: unknown[] = [];
  const store: ScoreStore = {
    findImage: vi.fn(async (id: string, org: string) =>
      id === 'img-1' && org === 'org-1' ? { key: 'org-1/img-1/a.jpg' } : null,
    ),
    readFile: vi.fn(async () => jpeg),
    saveScore: vi.fn(async (...args) => void saved.push(args)),
    ...overrides,
  };
  const ctx = { signal: new AbortController().signal, log: vi.fn() };
  return {
    store,
    saved,
    ctx,
    deps: { store, codec: sharpCodec, now: () => new Date('2026-12-09T00:00:00Z') },
  };
}

describe('score_image', () => {
  it('scores an image of the organization and stores the engine, score and details', async () => {
    const { deps, saved, ctx } = setup();
    const result = await scoreImage(deps, { imageId: 'img-1', organizationId: 'org-1' }, ctx);
    expect(result).toMatchObject({ status: 'success', image_id: 'img-1', engine: ENGINE_NAME });
    const [imageId, org, stored] = saved[0] as [
      string,
      string,
      { score: number; details: unknown[]; engine: string; updatedAt: Date },
    ];
    expect([imageId, org, stored.engine]).toEqual(['img-1', 'org-1', 'heuristic-v2.1']);
    expect(stored.details).toHaveLength(10);
    expect(stored.updatedAt.toISOString()).toBe('2026-12-09T00:00:00.000Z');
    expect(deps.store.findImage).toHaveBeenCalledWith('img-1', 'org-1');
  });

  it("treats another organization's image as not found", async () => {
    const { deps, saved, ctx } = setup();
    expect(await scoreImage(deps, { imageId: 'img-1', organizationId: 'org-2' }, ctx)).toEqual({
      status: 'failed',
      image_id: 'img-1',
      error: 'Image not found',
    });
    expect(saved).toHaveLength(0);
  });

  it('skips a file that has no score, refuses an empty key and reports read and decode failures', async () => {
    const reason = 'A sketch has no score.';
    const sketch = setup({ findImage: async () => ({ key: 'o/i/a.skt', notScored: reason }) });
    expect(
      await scoreImage(sketch.deps, { imageId: 'i', organizationId: 'o' }, sketch.ctx),
    ).toEqual({
      status: 'skipped',
      image_id: 'i',
      reason,
    });
    expect(sketch.store.readFile).not.toHaveBeenCalled();
    const empty = setup({ findImage: async () => ({ key: '' }) });
    expect(
      await scoreImage(empty.deps, { imageId: 'i', organizationId: 'o' }, empty.ctx),
    ).toMatchObject({ error: 'No file available' });
    const unreadable = setup({ readFile: async () => Promise.reject(new Error('disk gone')) });
    expect(
      await scoreImage(
        unreadable.deps,
        { imageId: 'img-1', organizationId: 'org-1' },
        unreadable.ctx,
      ),
    ).toEqual({ status: 'failed', image_id: 'img-1', error: 'disk gone' });
    const bad = setup({ readFile: async () => new Uint8Array([1, 2, 3]) });
    expect(
      (await scoreImage(bad.deps, { imageId: 'img-1', organizationId: 'org-1' }, bad.ctx)).status,
    ).toBe('failed');
    const refused = setup();
    const result = await scoreImage(
      { ...refused.deps, checkImage: () => Promise.reject(new Error('too many pixels')) },
      { imageId: 'img-1', organizationId: 'org-1' },
      refused.ctx,
    );
    expect(result).toEqual({ status: 'failed', image_id: 'img-1', error: 'too many pixels' });
  });

  it('never swallows the soft time limit', async () => {
    const { deps } = setup();
    const controller = new AbortController();
    controller.abort();
    await expect(
      scoreImage(
        deps,
        { imageId: 'img-1', organizationId: 'org-1' },
        { signal: controller.signal, log: () => undefined },
      ),
    ).rejects.toThrow();
    const noExif = setup();
    const withSummarizer = await scoreImage(
      { ...noExif.deps, summarizeExif: () => ({ valid: false, tags: {}, hasThumbnail: false }) },
      { imageId: 'img-1', organizationId: 'org-1' },
      noExif.ctx,
    );
    expect(withSummarizer.status).toBe('success');
  });

  it('scores through `compute` when it is given (a worker child), with no codec, and needs one of the two', async () => {
    const { deps, ctx } = setup();
    const compute = vi.fn(async () => ({ score: 0.25, tests: [] }));
    const rest = { store: deps.store };
    const done = await scoreImage(
      { ...rest, compute },
      { imageId: 'img-1', organizationId: 'org-1' },
      ctx,
    );
    expect(done).toMatchObject({ status: 'success', score: 0.25 });
    expect(compute).toHaveBeenCalledTimes(1);
    const none = await scoreImage(rest, { imageId: 'img-1', organizationId: 'org-1' }, ctx);
    expect(none).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('codec or a compute'),
    });
  });

  it('carries the task registrations', () => {
    expect(SCORE_IMAGE_TASK).toEqual({
      name: 'images.score_image',
      queue: 'pipeline',
      softTimeLimitSeconds: 120,
      timeLimitSeconds: 150,
    });
    expect(SCORE_BATCH_TASK).toMatchObject({ name: 'images.score_batch', queue: 'quick' });
  });
});

describe('score_batch', () => {
  const log = { log: vi.fn() };
  it('queues one score per image of the organization', async () => {
    const enqueue = vi.fn(async () => 'id');
    const result = await scoreBatch(
      { imageIds: async (b, o) => (b === 'b1' && o === 'o1' ? ['a', 'b'] : null), enqueue },
      { batchId: 'b1', organizationId: 'o1' },
      log,
    );
    expect(result).toEqual({ status: 'dispatched', batch_id: 'b1', dispatched: 2 });
    expect(enqueue).toHaveBeenCalledWith('a', 'o1');
    expect(enqueue).toHaveBeenCalledWith('b', 'o1');
  });

  it('reports a foreign batch and an empty one', async () => {
    const enqueue = vi.fn();
    const deps = { imageIds: async (b: string) => (b === 'empty' ? [] : null), enqueue };
    expect(await scoreBatch(deps, { batchId: 'x', organizationId: 'o1' }, log)).toEqual({
      status: 'failed',
      batch_id: 'x',
      error: 'Batch not found',
    });
    expect(await scoreBatch(deps, { batchId: 'empty', organizationId: 'o1' }, log)).toEqual({
      status: 'skipped',
      batch_id: 'empty',
      dispatched: 0,
    });
    expect(enqueue).not.toHaveBeenCalled();
  });
});
