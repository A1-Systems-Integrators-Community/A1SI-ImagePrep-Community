// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { create } from 'zustand';
import type { Folder } from '@/types';
import * as api from '@/api/endpoints';

interface FoldersState {
  items: Folder[];
  currentFolderId: string | null;
  breadcrumb: Folder[];
  isLoading: boolean;
  error: string | null;
  selectedFolderIds: Set<string>;

  fetchFolders: (parentId?: string | null) => Promise<void>;
  navigateToFolder: (folderId: string | null) => Promise<void>;
  createFolder: (name: string) => Promise<Folder>;
  renameFolder: (id: string, name: string) => Promise<void>;
  deleteFolder: (id: string) => Promise<void>;
  toggleFolderSelection: (id: string) => void;
  selectAllFolders: () => void;
  clearFolderSelection: () => void;
  reset: () => void;
}

/** Counts the requests of each kind, so the answer of an older one never lands over a newer one's. */
let navigation = 0;
let listing = 0;

const initialState = {
  items: [] as Folder[],
  currentFolderId: null as string | null,
  breadcrumb: [] as Folder[],
  isLoading: false,
  error: null as string | null,
  selectedFolderIds: new Set<string>(),
};

export const useFoldersStore = create<FoldersState>((set, get) => ({
  ...initialState,

  fetchFolders: async (parentId) => {
    const mine = ++listing;
    set({ isLoading: true, error: null });
    try {
      const parent = parentId ?? 'root';
      const { data } = await api.listFolders({ parent });
      if (mine === listing) set({ items: data, isLoading: false });
    } catch (err) {
      if (mine === listing) set({ error: (err as Error).message, isLoading: false });
    }
  },

  navigateToFolder: async (folderId) => {
    const mine = ++navigation;
    set({ currentFolderId: folderId, isLoading: true, selectedFolderIds: new Set() });

    // Build breadcrumb by walking parent chain
    if (folderId) {
      try {
        const breadcrumb: Folder[] = [];
        let currentId: string | null = folderId;
        while (currentId) {
          const { data: folder } = await api.getFolder(currentId);
          breadcrumb.unshift(folder);
          currentId = folder.parent;
        }
        if (mine === navigation) set({ breadcrumb });
      } catch {
        if (mine === navigation) set({ breadcrumb: [] });
      }
    } else {
      set({ breadcrumb: [] });
    }

    // Fetch folders at this level, unless another folder was asked for meanwhile
    if (mine === navigation) await get().fetchFolders(folderId);
  },

  createFolder: async (name) => {
    const { currentFolderId } = get();
    const payload: { name: string; parent?: string } = { name };
    if (currentFolderId) payload.parent = currentFolderId;
    const { data } = await api.createFolder(payload);
    set((state) => ({
      items: [...state.items, data].sort((a, b) => a.name.localeCompare(b.name)),
    }));
    return data;
  },

  renameFolder: async (id, name) => {
    await api.updateFolder(id, { name });
    set((state) => ({
      items: state.items
        .map((f) => (f.id === id ? { ...f, name } : f))
        .sort((a, b) => a.name.localeCompare(b.name)),
    }));
  },

  deleteFolder: async (id) => {
    await api.deleteFolder(id);
    set((state) => ({
      items: state.items.filter((f) => f.id !== id),
      selectedFolderIds: new Set([...state.selectedFolderIds].filter((fid) => fid !== id)),
    }));
  },

  toggleFolderSelection: (id) =>
    set((state) => {
      const next = new Set(state.selectedFolderIds);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return { selectedFolderIds: next };
    }),

  selectAllFolders: () =>
    set((state) => ({ selectedFolderIds: new Set(state.items.map((f) => f.id)) })),

  clearFolderSelection: () => set({ selectedFolderIds: new Set() }),

  reset: () => set(initialState),
}));
