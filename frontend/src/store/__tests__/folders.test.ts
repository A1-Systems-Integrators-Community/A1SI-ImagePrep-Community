// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useFoldersStore } from '../folders';
import * as api from '@/api/endpoints';
import type { Folder } from '@/types';

vi.mock('@/api/endpoints', () => ({
  listFolders: vi.fn(),
  getFolder: vi.fn(),
  createFolder: vi.fn(),
  updateFolder: vi.fn(),
  deleteFolder: vi.fn(),
}));

function makeFolder(id: string, name?: string): Folder {
  return {
    id,
    name: name ?? `Folder-${id}`,
    parent: null,
    image_count: 0,
    subfolder_count: 0,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
}

const testFolders = [
  makeFolder('f-1', 'Alpha'),
  makeFolder('f-2', 'Beta'),
  makeFolder('f-3', 'Gamma'),
];

describe('useFoldersStore — selection actions', () => {
  beforeEach(() => {
    useFoldersStore.setState({
      items: [...testFolders],
      currentFolderId: null,
      breadcrumb: [],
      isLoading: false,
      error: null,
      selectedFolderIds: new Set(),
    });
  });

  describe('toggleFolderSelection', () => {
    it('selects an unselected folder', () => {
      useFoldersStore.getState().toggleFolderSelection('f-1');
      expect(useFoldersStore.getState().selectedFolderIds.has('f-1')).toBe(true);
    });

    it('deselects a selected folder', () => {
      useFoldersStore.setState({ selectedFolderIds: new Set(['f-1']) });
      useFoldersStore.getState().toggleFolderSelection('f-1');
      expect(useFoldersStore.getState().selectedFolderIds.has('f-1')).toBe(false);
    });

    it('only affects the targeted folder', () => {
      useFoldersStore.setState({ selectedFolderIds: new Set(['f-1', 'f-2']) });
      useFoldersStore.getState().toggleFolderSelection('f-1');
      const ids = useFoldersStore.getState().selectedFolderIds;
      expect(ids.has('f-1')).toBe(false);
      expect(ids.has('f-2')).toBe(true);
    });
  });

  describe('selectAllFolders', () => {
    it('selects all folders in items', () => {
      useFoldersStore.getState().selectAllFolders();
      const ids = useFoldersStore.getState().selectedFolderIds;
      expect(ids.size).toBe(3);
      expect(ids.has('f-1')).toBe(true);
      expect(ids.has('f-2')).toBe(true);
      expect(ids.has('f-3')).toBe(true);
    });

    it('replaces any previous selection', () => {
      useFoldersStore.setState({ selectedFolderIds: new Set(['f-1']) });
      useFoldersStore.getState().selectAllFolders();
      expect(useFoldersStore.getState().selectedFolderIds.size).toBe(3);
    });

    it('results in empty set when items are empty', () => {
      useFoldersStore.setState({ items: [] });
      useFoldersStore.getState().selectAllFolders();
      expect(useFoldersStore.getState().selectedFolderIds.size).toBe(0);
    });
  });

  describe('clearFolderSelection', () => {
    it('empties the selection', () => {
      useFoldersStore.setState({ selectedFolderIds: new Set(['f-1', 'f-2', 'f-3']) });
      useFoldersStore.getState().clearFolderSelection();
      expect(useFoldersStore.getState().selectedFolderIds.size).toBe(0);
    });

    it('is a no-op when already empty', () => {
      useFoldersStore.getState().clearFolderSelection();
      expect(useFoldersStore.getState().selectedFolderIds.size).toBe(0);
    });
  });

  describe('reset', () => {
    it('clears selection along with all other state', () => {
      useFoldersStore.setState({
        selectedFolderIds: new Set(['f-1', 'f-2']),
        currentFolderId: 'f-1',
        error: 'some error',
      });
      useFoldersStore.getState().reset();
      const state = useFoldersStore.getState();
      expect(state.selectedFolderIds.size).toBe(0);
      expect(state.currentFolderId).toBeNull();
      expect(state.error).toBeNull();
      expect(state.items).toEqual([]);
    });
  });
});

// ── Async folder actions ───────────────────────────────────────────────

describe('useFoldersStore — async actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useFoldersStore.setState({
      items: [],
      currentFolderId: null,
      breadcrumb: [],
      isLoading: false,
      error: null,
      selectedFolderIds: new Set(),
    });
  });

  describe('fetchFolders', () => {
    it('loads folders into items', async () => {
      vi.mocked(api.listFolders).mockResolvedValueOnce({ data: [...testFolders] } as never);
      await useFoldersStore.getState().fetchFolders();
      expect(useFoldersStore.getState().items).toEqual(testFolders);
      expect(useFoldersStore.getState().isLoading).toBe(false);
      expect(useFoldersStore.getState().error).toBeNull();
    });

    it('uses "root" parent when no parentId is given', async () => {
      vi.mocked(api.listFolders).mockResolvedValueOnce({ data: [] } as never);
      await useFoldersStore.getState().fetchFolders();
      expect(vi.mocked(api.listFolders)).toHaveBeenCalledWith({ parent: 'root' });
    });

    it('passes parentId when given', async () => {
      vi.mocked(api.listFolders).mockResolvedValueOnce({ data: [] } as never);
      await useFoldersStore.getState().fetchFolders('f-1');
      expect(vi.mocked(api.listFolders)).toHaveBeenCalledWith({ parent: 'f-1' });
    });

    it('records error and clears loading on failure', async () => {
      vi.mocked(api.listFolders).mockRejectedValueOnce(new Error('boom'));
      await useFoldersStore.getState().fetchFolders();
      expect(useFoldersStore.getState().error).toBe('boom');
      expect(useFoldersStore.getState().isLoading).toBe(false);
    });

    it('toggles isLoading during fetch', async () => {
      vi.mocked(api.listFolders).mockResolvedValueOnce({ data: [] } as never);
      const promise = useFoldersStore.getState().fetchFolders();
      expect(useFoldersStore.getState().isLoading).toBe(true);
      await promise;
      expect(useFoldersStore.getState().isLoading).toBe(false);
    });
  });

  describe('two folder changes in a row', () => {
    it('keep the later one: the older answer arriving last changes nothing', async () => {
      let answerOld: (value: unknown) => void = () => {};
      const old = { ...makeFolder('old', 'Old'), parent: null };
      const fresh = { ...makeFolder('new', 'New'), parent: null };
      // The older request's breadcrumb lookup is slow; the newer one's is quick
      vi.mocked(api.getFolder).mockImplementationOnce(
        () => new Promise((resolve) => (answerOld = resolve)) as never,
      );
      vi.mocked(api.getFolder).mockResolvedValueOnce({ data: fresh } as never);
      vi.mocked(api.listFolders).mockResolvedValue({ data: [makeFolder('child')] } as never);

      const first = useFoldersStore.getState().navigateToFolder('old');
      await useFoldersStore.getState().navigateToFolder('new');
      answerOld({ data: old });
      await first;

      const state = useFoldersStore.getState();
      expect(state.currentFolderId).toBe('new');
      expect(state.breadcrumb.map((f) => f.id)).toEqual(['new']);
      // And the older one never went on to list its own level over the newer one's
      expect(vi.mocked(api.listFolders)).toHaveBeenCalledTimes(1);
    });
  });

  describe('navigateToFolder', () => {
    it('clears breadcrumb when folderId is null and fetches root', async () => {
      useFoldersStore.setState({ breadcrumb: [makeFolder('f-1')] });
      vi.mocked(api.listFolders).mockResolvedValueOnce({ data: testFolders } as never);
      await useFoldersStore.getState().navigateToFolder(null);
      expect(useFoldersStore.getState().currentFolderId).toBeNull();
      expect(useFoldersStore.getState().breadcrumb).toEqual([]);
      expect(useFoldersStore.getState().items).toEqual(testFolders);
    });

    it('walks parent chain to build breadcrumb', async () => {
      const child = { ...makeFolder('c-1', 'Child'), parent: 'p-1' };
      const parent = makeFolder('p-1', 'Parent');
      vi.mocked(api.getFolder).mockResolvedValueOnce({ data: child } as never);
      vi.mocked(api.getFolder).mockResolvedValueOnce({ data: parent } as never);
      vi.mocked(api.listFolders).mockResolvedValueOnce({ data: [] } as never);
      await useFoldersStore.getState().navigateToFolder('c-1');
      const crumb = useFoldersStore.getState().breadcrumb;
      expect(crumb.map((f) => f.id)).toEqual(['p-1', 'c-1']);
      expect(useFoldersStore.getState().currentFolderId).toBe('c-1');
    });

    it('clears breadcrumb on breadcrumb-fetch error', async () => {
      vi.mocked(api.getFolder).mockRejectedValueOnce(new Error('not found'));
      vi.mocked(api.listFolders).mockResolvedValueOnce({ data: [] } as never);
      await useFoldersStore.getState().navigateToFolder('missing');
      expect(useFoldersStore.getState().breadcrumb).toEqual([]);
    });

    it('clears selectedFolderIds when navigating', async () => {
      useFoldersStore.setState({ selectedFolderIds: new Set(['x']) });
      vi.mocked(api.listFolders).mockResolvedValueOnce({ data: [] } as never);
      await useFoldersStore.getState().navigateToFolder(null);
      expect(useFoldersStore.getState().selectedFolderIds.size).toBe(0);
    });
  });

  describe('createFolder', () => {
    it('appends the new folder sorted alphabetically', async () => {
      const apple = makeFolder('f-apple', 'Apple');
      const cherry = makeFolder('f-cherry', 'Cherry');
      const banana = makeFolder('f-banana', 'Banana');
      useFoldersStore.setState({ items: [apple, cherry] });
      vi.mocked(api.createFolder).mockResolvedValueOnce({ data: banana } as never);
      const created = await useFoldersStore.getState().createFolder('Banana');
      expect(created).toBe(banana);
      expect(useFoldersStore.getState().items.map((f) => f.name)).toEqual([
        'Apple',
        'Banana',
        'Cherry',
      ]);
    });

    it('includes parent when currentFolderId is set', async () => {
      useFoldersStore.setState({ currentFolderId: 'parent-1' });
      vi.mocked(api.createFolder).mockResolvedValueOnce({ data: makeFolder('new') } as never);
      await useFoldersStore.getState().createFolder('Sub');
      expect(vi.mocked(api.createFolder)).toHaveBeenCalledWith({ name: 'Sub', parent: 'parent-1' });
    });

    it('omits parent when at the root', async () => {
      vi.mocked(api.createFolder).mockResolvedValueOnce({ data: makeFolder('new') } as never);
      await useFoldersStore.getState().createFolder('Root');
      expect(vi.mocked(api.createFolder)).toHaveBeenCalledWith({ name: 'Root' });
    });
  });

  describe('renameFolder', () => {
    it('updates the folder name and re-sorts', async () => {
      const a = makeFolder('a', 'Apple');
      const b = makeFolder('b', 'Banana');
      useFoldersStore.setState({ items: [a, b] });
      vi.mocked(api.updateFolder).mockResolvedValueOnce({ data: { ...a, name: 'Zebra' } } as never);
      await useFoldersStore.getState().renameFolder('a', 'Zebra');
      expect(useFoldersStore.getState().items.map((f) => f.name)).toEqual(['Banana', 'Zebra']);
    });

    it('leaves unrelated folders untouched', async () => {
      const a = makeFolder('a', 'Apple');
      const b = makeFolder('b', 'Banana');
      useFoldersStore.setState({ items: [a, b] });
      vi.mocked(api.updateFolder).mockResolvedValueOnce({
        data: { ...a, name: 'Avocado' },
      } as never);
      await useFoldersStore.getState().renameFolder('a', 'Avocado');
      const items = useFoldersStore.getState().items;
      expect(items.find((f) => f.id === 'b')?.name).toBe('Banana');
    });
  });

  describe('deleteFolder', () => {
    it('removes the folder from items', async () => {
      useFoldersStore.setState({ items: [...testFolders] });
      vi.mocked(api.deleteFolder).mockResolvedValueOnce({ data: {} } as never);
      await useFoldersStore.getState().deleteFolder('f-2');
      expect(useFoldersStore.getState().items.map((f) => f.id)).toEqual(['f-1', 'f-3']);
    });

    it('also removes the folder from the selection set', async () => {
      useFoldersStore.setState({
        items: [...testFolders],
        selectedFolderIds: new Set(['f-1', 'f-2']),
      });
      vi.mocked(api.deleteFolder).mockResolvedValueOnce({ data: {} } as never);
      await useFoldersStore.getState().deleteFolder('f-1');
      expect(useFoldersStore.getState().selectedFolderIds.has('f-1')).toBe(false);
      expect(useFoldersStore.getState().selectedFolderIds.has('f-2')).toBe(true);
    });
  });
});
