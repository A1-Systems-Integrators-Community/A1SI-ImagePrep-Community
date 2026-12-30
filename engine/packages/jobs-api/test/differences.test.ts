// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies in tests are untyped JSON */
// The behaviours kept on purpose, each with its entry in engine/conformance/accepted.json (the
// entry's `test` is this file, and `checkData` requires the id to appear in a title here).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbTime, hex, insertImage, makeJobsApp, type TestApi } from './helpers.js';

let api: TestApi;
beforeAll(async () => {
  api = await makeJobsApp();
});
afterAll(() => api.close());

const raw = (method: 'POST' | 'PATCH', url: string, text: string) =>
  api.json<Record<string, any>>({
    method,
    url,
    payload: text,
    headers: { 'content-type': 'application/json' },
  });

describe('accepted differences (accepted.json)', () => {
  it('A-J02: JSON 2.0 is the number 2: a choice or a list item written as a float is taken', async () => {
    // JavaScript's parser cannot tell 2.0 from 2.
    const made = await raw(
      'POST',
      '/api/v1/presets/',
      '{"name": "float scale", "upscale_scale": 2.0}',
    );
    expect(made.status).toBe(201);
    expect(made.body.upscale_scale).toBe(2);
    const fill = await raw(
      'POST',
      '/api/v1/presets/',
      '{"name": "float fill", "rotation_fill_color": [1.0, 2, 3]}',
    );
    expect(fill.status).toBe(201);
    expect(fill.body.rotation_fill_color).toEqual([1, 2, 3]);
  });

  it('A-J03: a batch copy named with a JSON float is stored as the integer text', async () => {
    const batch = await api.json<{ id: string }>({
      method: 'POST',
      url: '/api/v1/batches/',
      payload: { name: 'source' },
    });
    const copy = await raw('POST', `/api/v1/batches/${batch.body.id}/duplicate/`, '{"name": 1.0}');
    expect(copy.status).toBe(201);
    // stored as the integer text
    expect(copy.body.name).toBe('1');
  });

  it('A-J04: memberships tied on order and time are listed by id', async () => {
    const batch = await api.json<{ id: string }>({
      method: 'POST',
      url: '/api/v1/batches/',
      payload: { name: 'ties' },
    });
    const images = [await insertImage(api), await insertImage(api), await insertImage(api)];
    const at = dbTime();
    const batchId = batch.body.id.replaceAll('-', '');
    for (const imageId of images) {
      await api.db
        .insertInto('batches_batchimage')
        .values({ order: 0, added_at: at, batch_id: batchId, image_id: imageId })
        .execute();
    }
    const detail = await api.json<{ images: { id: number; image: { id: string } }[] }>({
      method: 'GET',
      url: `/api/v1/batches/${batch.body.id}/`,
    });
    const ids = detail.body.images.map((m) => m.id);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(hex()).toHaveLength(32);
  });
});
