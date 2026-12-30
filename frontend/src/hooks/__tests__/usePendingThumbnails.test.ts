// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import type { Image } from '@/types';
import { PENDING_POLL_BATCH, PENDING_POLL_MS, usePendingThumbnails } from '../usePendingThumbnails';

const getImage = vi.fn();
vi.mock('@/api/endpoints', () => ({
  getImage: (...args: unknown[]) => getImage(...args),
}));

const NOW = Date.parse('2026-11-02T12:00:00Z');

function image(id: string, overrides: Partial<Image> = {}): Image {
  return {
    id,
    filename: `${id}.tif`,
    thumbnail_url: null,
    thumbnails: { '96': null, '200': null, '400': null },
    created_at: new Date(NOW - 30_000).toISOString(),
    ...overrides,
  } as Image;
}

function made(id: string): Image {
  return image(id, {
    thumbnail_url: `https://api/${id}/400`,
    thumbnails: { '96': `https://api/${id}/96`, '200': null, '400': `https://api/${id}/400` },
  });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('usePendingThumbnails', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    getImage.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks about pending images every 5 s and hands over what it got', async () => {
    const apply = vi.fn();
    getImage.mockResolvedValueOnce({ data: image('a') }).mockResolvedValueOnce({ data: made('a') });
    renderHook(() => usePendingThumbnails([image('a')], apply));

    expect(getImage).not.toHaveBeenCalled();
    await advance(PENDING_POLL_MS);
    expect(getImage).toHaveBeenCalledWith('a');
    expect(apply).toHaveBeenLastCalledWith([image('a')]);

    // Still pending in the list it was given, so it asks again.
    await advance(PENDING_POLL_MS);
    expect(getImage).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenLastCalledWith([made('a')]);
  });

  it('keeps asking after a failed request', async () => {
    const apply = vi.fn();
    getImage
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ data: image('a') });
    renderHook(() => usePendingThumbnails([image('a')], apply));
    await advance(PENDING_POLL_MS);
    expect(apply).toHaveBeenLastCalledWith([]);
    await advance(PENDING_POLL_MS);
    expect(getImage).toHaveBeenCalledTimes(2);
  });

  it('stops once the list has no pending image', async () => {
    const apply = vi.fn();
    getImage.mockResolvedValue({ data: made('a') });
    const { rerender } = renderHook(({ items }) => usePendingThumbnails(items, apply), {
      initialProps: { items: [image('a')] },
    });
    await advance(PENDING_POLL_MS);
    rerender({ items: [made('a')] });
    await advance(PENDING_POLL_MS * 4);
    expect(getImage).toHaveBeenCalledTimes(1);
  });

  it('never asks about images with a thumbnail, or images older than ten minutes', async () => {
    const apply = vi.fn();
    const old = image('old', { created_at: new Date(NOW - 11 * 60_000).toISOString() });
    renderHook(() => usePendingThumbnails([made('a'), old], apply));
    await advance(PENDING_POLL_MS * 3);
    expect(getImage).not.toHaveBeenCalled();
  });

  it('asks about five at most per round', async () => {
    const apply = vi.fn();
    getImage.mockImplementation((id: string) => Promise.resolve({ data: image(id) }));
    const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => image(id));
    renderHook(() => usePendingThumbnails(items, apply));
    await advance(PENDING_POLL_MS);
    expect(getImage).toHaveBeenCalledTimes(PENDING_POLL_BATCH);
    expect(getImage.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('takes the pending images in turn, so seven are all asked about within two rounds', async () => {
    const apply = vi.fn();
    getImage.mockImplementation((id: string) => Promise.resolve({ data: image(id) }));
    const items = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => image(id));
    renderHook(() => usePendingThumbnails(items, apply));
    await advance(PENDING_POLL_MS);
    await advance(PENDING_POLL_MS);
    const asked = getImage.mock.calls.map(([id]) => id);
    expect(asked).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'a', 'b', 'c']);
    expect(new Set(asked).size).toBe(7);
  });

  it('carries on after the last image asked about, once the first ones have theirs', async () => {
    const apply = vi.fn();
    getImage.mockImplementation((id: string) => Promise.resolve({ data: image(id) }));
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const { rerender } = renderHook(({ items }) => usePendingThumbnails(items, apply), {
      initialProps: { items: ids.map((id) => image(id)) },
    });
    await advance(PENDING_POLL_MS);
    rerender({ items: ids.map((id) => (id <= 'e' ? made(id) : image(id))) });
    await advance(PENDING_POLL_MS);
    expect(getImage.mock.calls.slice(PENDING_POLL_BATCH).map(([id]) => id)).toEqual(['f', 'g']);
  });

  it('starts from the top of a list that no longer holds the last image asked about', async () => {
    const apply = vi.fn();
    getImage.mockImplementation((id: string) => Promise.resolve({ data: image(id) }));
    const { rerender } = renderHook(({ items }) => usePendingThumbnails(items, apply), {
      initialProps: { items: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => image(id)) },
    });
    await advance(PENDING_POLL_MS);
    rerender({ items: ['x', 'y'].map((id) => image(id)) });
    await advance(PENDING_POLL_MS);
    expect(getImage.mock.calls.slice(PENDING_POLL_BATCH).map(([id]) => id)).toEqual(['x', 'y']);
  });

  it('drops a response that arrives after unmount', async () => {
    const apply = vi.fn();
    let resolve!: (value: { data: Image }) => void;
    getImage.mockReturnValueOnce(new Promise((r) => (resolve = r)));
    const { unmount } = renderHook(() => usePendingThumbnails([image('a')], apply));
    await advance(PENDING_POLL_MS);
    unmount();
    await act(async () => {
      resolve({ data: made('a') });
    });
    expect(apply).not.toHaveBeenCalled();
  });
});
