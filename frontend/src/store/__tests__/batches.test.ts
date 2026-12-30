// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Batch, PaginatedResponse } from '@/types';

vi.mock('@/api/endpoints', () => ({
  listBatches: vi.fn(),
  createBatch: vi.fn(),
  deleteBatch: vi.fn(),
  updateBatch: vi.fn(),
  duplicateBatch: vi.fn(),
}));

import { useBatchesStore } from '../batches';
import * as api from '@/api/endpoints';

const mockListBatches = vi.mocked(api.listBatches);
const mockCreateBatch = vi.mocked(api.createBatch);
const mockDeleteBatch = vi.mocked(api.deleteBatch);
const mockUpdateBatch = vi.mocked(api.updateBatch);
const mockDuplicateBatch = vi.mocked(api.duplicateBatch);

function makeBatch(id: string, name = 'Batch'): Batch {
  return {
    id,
    organization: 1,
    created_by: 1,
    created_by_username: 'user-1',
    name,
    description: '',
    image_count: 0,
    created_at: '2025-06-01T00:00:00Z',
    updated_at: '2025-06-01T00:00:00Z',
  };
}

describe('useBatchesStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBatchesStore.setState({
      items: [],
      cursor: null,
      hasNext: false,
      total: null,
      listParams: {},
      isLoading: false,
      error: null,
    });
  });

  describe('initial state', () => {
    it('starts with empty items and no loading/error', () => {
      const state = useBatchesStore.getState();
      expect(state.items).toEqual([]);
      expect(state.cursor).toBeNull();
      expect(state.hasNext).toBe(false);
      expect(state.isLoading).toBe(false);
      expect(state.error).toBeNull();
    });
  });

  describe('fetchBatches', () => {
    it('fetches batches and updates state on success', async () => {
      const batches = [makeBatch('b-1'), makeBatch('b-2')];
      mockListBatches.mockResolvedValue({
        data: {
          results: batches,
          has_next: true,
          next: '/api/v1/batches/?cursor=cursor-abc',
          previous: null,
        } as PaginatedResponse<Batch>,
      } as never);

      await useBatchesStore.getState().fetchBatches();
      const state = useBatchesStore.getState();
      expect(state.items).toEqual(batches);
      expect(state.hasNext).toBe(true);
      expect(state.cursor).toBe('cursor-abc');
      expect(state.isLoading).toBe(false);
      expect(state.error).toBeNull();
    });

    it('sets error on failure', async () => {
      mockListBatches.mockRejectedValue(new Error('Network error'));

      await useBatchesStore.getState().fetchBatches();
      const state = useBatchesStore.getState();
      expect(state.error).toBe('Network error');
      expect(state.isLoading).toBe(false);
      expect(state.items).toEqual([]);
    });

    it('sends the params given and keeps the whole count', async () => {
      mockListBatches.mockResolvedValue({
        data: { count: 58, results: [makeBatch('b-1')], next: null, previous: null },
      } as never);

      await useBatchesStore.getState().fetchBatches({ search: 'photos' });

      expect(mockListBatches).toHaveBeenCalledWith({ search: 'photos' });
      expect(useBatchesStore.getState().total).toBe(58);
    });

    it('moves the count with batches made and deleted here', async () => {
      useBatchesStore.setState({ total: 58, items: [makeBatch('b-1')] });
      mockCreateBatch.mockResolvedValue({ data: makeBatch('b-2') } as never);
      mockDeleteBatch.mockResolvedValue({} as never);

      await useBatchesStore.getState().createBatch({ name: 'New' });
      expect(useBatchesStore.getState().total).toBe(59);
      await useBatchesStore.getState().deleteBatch('b-1');
      expect(useBatchesStore.getState().total).toBe(58);
    });
  });

  describe('fetchMore', () => {
    it('does nothing when hasNext is false', async () => {
      useBatchesStore.setState({ hasNext: false, cursor: null });
      await useBatchesStore.getState().fetchMore();
      expect(mockListBatches).not.toHaveBeenCalled();
    });

    it('appends results to existing items', async () => {
      const existing = [makeBatch('b-1')];
      const newBatches = [makeBatch('b-2')];
      useBatchesStore.setState({ items: existing, hasNext: true, cursor: 'c1' });
      mockListBatches.mockResolvedValue({
        data: { results: newBatches, has_next: false, next: null, previous: null },
      } as never);

      await useBatchesStore.getState().fetchMore();
      expect(useBatchesStore.getState().items).toEqual([...existing, ...newBatches]);
    });

    it('sends only the cursor from the next URL, with the search again', async () => {
      const page = (next: string | null) =>
        ({ data: { results: [], next, previous: null } }) as never;
      mockListBatches
        .mockResolvedValueOnce(page('/api/v1/batches/?cursor=cD0y&search=a'))
        .mockResolvedValueOnce(page(null));

      await useBatchesStore.getState().fetchBatches({ search: 'a' });
      await useBatchesStore.getState().fetchMore();

      expect(mockListBatches).toHaveBeenLastCalledWith({ search: 'a', cursor: 'cD0y' });
      expect(useBatchesStore.getState().hasNext).toBe(false);
    });

    it('drops a next page that arrives after a newer list was asked for', async () => {
      let answer: (value: unknown) => void = () => {};
      useBatchesStore.setState({ hasNext: true, cursor: 'c1' });
      mockListBatches
        .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)) as never)
        .mockResolvedValueOnce({
          data: { results: [makeBatch('new')], next: null, previous: null },
        } as never);

      const stale = useBatchesStore.getState().fetchMore();
      await useBatchesStore.getState().fetchBatches({ search: 'other' });
      answer({ data: { results: [makeBatch('old')], next: null, previous: null } });
      await stale;

      expect(useBatchesStore.getState().items.map((b) => b.id)).toEqual(['new']);
    });

    it('keeps the loaded batches and says why when the next page fails', async () => {
      useBatchesStore.setState({ items: [makeBatch('b-1')], hasNext: true, cursor: 'c1' });
      mockListBatches.mockRejectedValue(new Error('Too many requests'));

      await useBatchesStore.getState().fetchMore();

      expect(useBatchesStore.getState().items).toHaveLength(1);
      expect(useBatchesStore.getState().error).toBe('Too many requests');
      expect(useBatchesStore.getState().hasNext).toBe(true);
    });
  });

  it('offers no next page after a failed list: its cursor belonged to the list before', async () => {
    useBatchesStore.setState({ items: [makeBatch('b-1')], hasNext: true, cursor: 'c1' });
    mockListBatches.mockRejectedValue(new Error('Too many requests'));

    await useBatchesStore.getState().fetchBatches({ search: 'new' });
    await useBatchesStore.getState().fetchMore();

    expect(mockListBatches).toHaveBeenCalledOnce();
    expect(useBatchesStore.getState().hasNext).toBe(false);
    // The list before's batches don't stand as the new search's answer
    expect(useBatchesStore.getState().items).toEqual([]);
  });

  describe('createBatch', () => {
    it('prepends new batch to items', async () => {
      const existing = [makeBatch('b-1')];
      useBatchesStore.setState({ items: existing });
      const newBatch = makeBatch('b-2', 'New Batch');
      mockCreateBatch.mockResolvedValue({ data: newBatch } as never);

      const result = await useBatchesStore.getState().createBatch({ name: 'New Batch' });
      expect(result).toEqual(newBatch);
      expect(useBatchesStore.getState().items[0].id).toBe('b-2');
      expect(useBatchesStore.getState().items).toHaveLength(2);
    });
  });

  describe('deleteBatch', () => {
    it('removes batch from items on success', async () => {
      useBatchesStore.setState({ items: [makeBatch('b-1'), makeBatch('b-2')] });
      mockDeleteBatch.mockResolvedValue({} as never);

      await useBatchesStore.getState().deleteBatch('b-1');
      const items = useBatchesStore.getState().items;
      expect(items).toHaveLength(1);
      expect(items[0].id).toBe('b-2');
    });
  });

  describe('renameBatch', () => {
    it('calls PATCH and updates the item in store', async () => {
      const original = makeBatch('b-1', 'Old Name');
      useBatchesStore.setState({ items: [original, makeBatch('b-2')] });
      mockUpdateBatch.mockResolvedValue({
        data: { ...original, name: 'New Name' },
      } as never);

      await useBatchesStore.getState().renameBatch('b-1', 'New Name');
      expect(mockUpdateBatch).toHaveBeenCalledWith('b-1', { name: 'New Name' });
      const items = useBatchesStore.getState().items;
      expect(items[0].name).toBe('New Name');
      expect(items[1].id).toBe('b-2');
    });

    it('does not modify other batches', async () => {
      const b1 = makeBatch('b-1', 'Batch 1');
      const b2 = makeBatch('b-2', 'Batch 2');
      useBatchesStore.setState({ items: [b1, b2] });
      mockUpdateBatch.mockResolvedValue({
        data: { ...b1, name: 'Renamed' },
      } as never);

      await useBatchesStore.getState().renameBatch('b-1', 'Renamed');
      expect(useBatchesStore.getState().items[1].name).toBe('Batch 2');
    });
  });

  describe('duplicateBatch', () => {
    it('calls POST and prepends new batch to items', async () => {
      const existing = [makeBatch('b-1')];
      useBatchesStore.setState({ items: existing });
      const duplicated = makeBatch('b-dup', 'Batch (copy)');
      mockDuplicateBatch.mockResolvedValue({ data: duplicated } as never);

      const result = await useBatchesStore.getState().duplicateBatch('b-1');
      expect(mockDuplicateBatch).toHaveBeenCalledWith('b-1', undefined);
      expect(result).toEqual(duplicated);
      const items = useBatchesStore.getState().items;
      expect(items[0].id).toBe('b-dup');
      expect(items).toHaveLength(2);
    });

    it('passes custom name when provided', async () => {
      useBatchesStore.setState({ items: [makeBatch('b-1')] });
      const duplicated = makeBatch('b-dup', 'Custom Copy');
      mockDuplicateBatch.mockResolvedValue({ data: duplicated } as never);

      await useBatchesStore.getState().duplicateBatch('b-1', 'Custom Copy');
      expect(mockDuplicateBatch).toHaveBeenCalledWith('b-1', 'Custom Copy');
    });
  });
});
