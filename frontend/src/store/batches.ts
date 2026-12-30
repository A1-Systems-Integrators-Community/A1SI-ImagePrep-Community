// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { create } from 'zustand';
import type { Batch } from '@/types';
import * as api from '@/api/endpoints';
import { extractCursor } from '@/utils/pagination';

interface BatchesState {
  items: Batch[];
  cursor: string | null;
  hasNext: boolean;
  /** How many batches the list holds in all, of which `items` are the pages loaded; null unknown. */
  total: number | null;
  /**
   * The params of the last `fetchBatches`. `fetchMore` sends them again, because the cursor encodes
   * only the position, and an answer that arrives after a newer list was asked for is dropped.
   */
  listParams: api.BatchListParams;
  isLoading: boolean;
  error: string | null;

  fetchBatches: (params?: api.BatchListParams) => Promise<void>;
  fetchMore: () => Promise<void>;
  createBatch: (data: { name: string; description?: string }) => Promise<Batch>;
  deleteBatch: (id: string) => Promise<void>;
  renameBatch: (id: string, name: string) => Promise<void>;
  duplicateBatch: (id: string, name?: string) => Promise<Batch>;
  reset: () => void;
}

const initialBatchState = {
  items: [] as Batch[],
  cursor: null as string | null,
  hasNext: false,
  total: null as number | null,
  listParams: {} as api.BatchListParams,
  isLoading: false,
  error: null as string | null,
};

/** The total after adding or removing `by` batches here; unknown stays unknown. */
const moved = (total: number | null, by: number) => (total === null ? null : total + by);

export const useBatchesStore = create<BatchesState>((set, get) => ({
  ...initialBatchState,

  fetchBatches: async (params) => {
    const listParams = { ...params };
    set({ isLoading: true, error: null, listParams });
    try {
      const { data } = await api.listBatches(listParams);
      if (get().listParams !== listParams) return;
      set({
        items: data.results,
        total: data.count ?? null,
        hasNext: data.next !== null,
        cursor: extractCursor(data.next),
        isLoading: false,
      });
    } catch (err) {
      if (get().listParams !== listParams) return;
      const status = (err as { response?: { status: number } }).response?.status;
      // The batches and the cursor were the list before's: they must not stand as this search's.
      const nothing = { items: [], hasNext: false, cursor: null, total: null, isLoading: false };
      set(status === 403 ? nothing : { error: (err as Error).message, ...nothing });
    }
  },

  fetchMore: async () => {
    const { cursor, hasNext, isLoading, listParams } = get();
    if (!hasNext || isLoading || !cursor) return;
    set({ isLoading: true, error: null });
    try {
      const { data } = await api.listBatches({ ...listParams, cursor });
      if (get().listParams !== listParams) return;
      set((state) => ({
        items: [...state.items, ...data.results],
        total: data.count ?? state.total,
        hasNext: data.next !== null,
        cursor: extractCursor(data.next),
        isLoading: false,
      }));
    } catch (err) {
      if (get().listParams !== listParams) return;
      set({ error: (err as Error).message, isLoading: false });
    }
  },

  createBatch: async (data) => {
    const { data: batch } = await api.createBatch(data);
    set((state) => ({ items: [batch, ...state.items], total: moved(state.total, 1) }));
    return batch;
  },

  deleteBatch: async (id) => {
    await api.deleteBatch(id);
    set((state) => ({
      items: state.items.filter((b) => b.id !== id),
      total: moved(state.total, -1),
    }));
  },

  renameBatch: async (id, name) => {
    const { data: updated } = await api.updateBatch(id, { name });
    set((state) => ({
      items: state.items.map((b) => (b.id === id ? { ...b, ...updated } : b)),
    }));
  },

  duplicateBatch: async (id, name) => {
    const { data: newBatch } = await api.duplicateBatch(id, name);
    set((state) => ({ items: [newBatch, ...state.items], total: moved(state.total, 1) }));
    return newBatch;
  },

  reset: () => set(initialBatchState),
}));
