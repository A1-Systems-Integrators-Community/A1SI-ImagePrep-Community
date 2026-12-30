// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AxiosError, AxiosHeaders, type AxiosResponse } from 'axios';
import { useImagesStore, shownSelection } from '../images';
import * as api from '@/api/endpoints';
import { LINK_LIFETIME_MS } from '@/utils/imageLinks';
import type { Image, BatchImage } from '@/types';

vi.mock('@/api/endpoints', () => ({
  listImages: vi.fn(),
  listBatchImages: vi.fn(),
}));

function makeImage(id: string): Image {
  return {
    id,
    organization: 1,
    uploaded_by: 1,
    uploaded_by_username: 'tester',
    folder: null,
    filename: `${id}.jpg`,
    content_type: 'image/jpeg',
    file_size: 1024,
    width: 800,
    height: 600,
    ai_detection_score: null,
    ai_detection_engine: null,
    ai_score_updated_at: null,
    ai_score_details: null,
    tags: [],
    exif_data: null,
    notes: '',
    is_deleted: false,
    outputs_count: 0,
    folder_name: null,
    thumbnail_url: null,
    thumbnails: { '96': null, '200': null, '400': null },
    file_url: null,
    created_at: '2025-06-01T00:00:00Z',
  } as Image;
}

function wrapAsBatchImage(img: Image, order = 0): BatchImage {
  return {
    id: `bi-${img.id}`,
    image: img,
    order,
    added_at: '2025-06-01T00:00:00Z',
  };
}

const testImages = [makeImage('img-1'), makeImage('img-2'), makeImage('img-3')];

/** A refused request as axios rejects it, with the API's `detail`. */
function refused(status: number, detail: string): AxiosError {
  return new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, {
    status,
    data: { detail },
    statusText: '',
    headers: {},
    config: { headers: new AxiosHeaders() },
  } as AxiosResponse);
}

const LIST_FAILED = 'The request failed. Try again in a moment.';

function deferred() {
  let resolve!: (value: never) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<never>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('useImagesStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useImagesStore.setState({
      items: [],
      selectedIds: new Set(),
      listParams: {},
      total: null,
      cursor: null,
      hasNext: false,
      isLoading: false,
      error: null,
      moreError: null,
      itemsFrom: null,
      activeBatchId: null,
      linksFetchedAt: null,
    });
  });

  describe('initial state', () => {
    it('starts with empty items and no selection', () => {
      const state = useImagesStore.getState();
      expect(state.items).toEqual([]);
      expect(state.selectedIds.size).toBe(0);
      expect(state.listParams).toEqual({});
      expect(state.isLoading).toBe(false);
    });
  });

  describe('selectImage', () => {
    it('adds an ID to selectedIds', () => {
      useImagesStore.getState().selectImage('img-1');
      expect(useImagesStore.getState().selectedIds.has('img-1')).toBe(true);
    });

    it('does not duplicate an already selected ID', () => {
      useImagesStore.getState().selectImage('img-1');
      useImagesStore.getState().selectImage('img-1');
      expect(useImagesStore.getState().selectedIds.size).toBe(1);
    });

    it('accumulates multiple selections', () => {
      useImagesStore.getState().selectImage('img-1');
      useImagesStore.getState().selectImage('img-2');
      const selected = useImagesStore.getState().selectedIds;
      expect(selected.size).toBe(2);
      expect(selected.has('img-1')).toBe(true);
      expect(selected.has('img-2')).toBe(true);
    });
  });

  describe('toggleSelection', () => {
    it('selects an unselected image', () => {
      useImagesStore.getState().toggleSelection('img-1');
      expect(useImagesStore.getState().selectedIds.has('img-1')).toBe(true);
    });

    it('deselects an already selected image', () => {
      useImagesStore.setState({ selectedIds: new Set(['img-1']) });
      useImagesStore.getState().toggleSelection('img-1');
      expect(useImagesStore.getState().selectedIds.has('img-1')).toBe(false);
    });
  });

  describe('selectAll', () => {
    it('selects all images in items', () => {
      useImagesStore.setState({ items: testImages });
      useImagesStore.getState().selectAll();
      const selected = useImagesStore.getState().selectedIds;
      expect(selected.size).toBe(3);
      expect(selected.has('img-1')).toBe(true);
      expect(selected.has('img-2')).toBe(true);
      expect(selected.has('img-3')).toBe(true);
    });

    it('selects nothing when items is empty', () => {
      useImagesStore.getState().selectAll();
      expect(useImagesStore.getState().selectedIds.size).toBe(0);
    });
  });

  describe('clearSelection', () => {
    it('clears all selections', () => {
      useImagesStore.setState({
        selectedIds: new Set(['img-1', 'img-2', 'img-3']),
      });
      useImagesStore.getState().clearSelection();
      expect(useImagesStore.getState().selectedIds.size).toBe(0);
    });
  });

  describe('selectRange', () => {
    it('selects images between two IDs inclusive', () => {
      useImagesStore.setState({ items: testImages });
      useImagesStore.getState().selectRange('img-1', 'img-3');
      const selected = useImagesStore.getState().selectedIds;
      expect(selected.size).toBe(3);
    });

    it('works regardless of start/end order', () => {
      useImagesStore.setState({ items: testImages });
      useImagesStore.getState().selectRange('img-3', 'img-1');
      expect(useImagesStore.getState().selectedIds.size).toBe(3);
    });

    it('does not change selection if either ID is not found', () => {
      useImagesStore.setState({ items: testImages });
      useImagesStore.getState().selectRange('img-1', 'nonexistent');
      expect(useImagesStore.getState().selectedIds.size).toBe(0);
    });

    it('preserves existing selections', () => {
      useImagesStore.setState({
        items: testImages,
        selectedIds: new Set(['img-1']),
      });
      useImagesStore.getState().selectRange('img-2', 'img-3');
      const selected = useImagesStore.getState().selectedIds;
      expect(selected.size).toBe(3);
      expect(selected.has('img-1')).toBe(true);
    });
  });

  // ── Mutators ────────────────────────────────────────────────────

  describe('reset', () => {
    it('reset restores initial state including activeBatchId', () => {
      useImagesStore.setState({
        items: testImages,
        selectedIds: new Set(['img-1']),
        listParams: { search: 'x' },
        activeBatchId: 'batch-9',
        cursor: 'cur-123',
        hasNext: true,
      });
      useImagesStore.getState().reset();
      const s = useImagesStore.getState();
      expect(s.items).toEqual([]);
      expect(s.selectedIds.size).toBe(0);
      expect(s.listParams).toEqual({});
      expect(s.activeBatchId).toBeNull();
      expect(s.cursor).toBeNull();
      expect(s.hasNext).toBe(false);
    });
  });

  // ── Async fetch ────────────────────────────────────────────────

  describe('fetchImages', () => {
    it('populates items, hasNext=false when next is null', async () => {
      vi.mocked(api.listImages).mockResolvedValueOnce({
        data: { results: testImages, count: 3, next: null, previous: null },
      } as never);
      await useImagesStore.getState().fetchImages();
      const s = useImagesStore.getState();
      expect(s.items).toEqual(testImages);
      expect(s.hasNext).toBe(false);
      expect(s.cursor).toBeNull();
      expect(s.isLoading).toBe(false);
    });

    it('extracts cursor from next URL when present', async () => {
      vi.mocked(api.listImages).mockResolvedValueOnce({
        data: {
          results: testImages,
          count: 3,
          next: 'http://api/images/?cursor=ABC123&page_size=20',
          previous: null,
        },
      } as never);
      await useImagesStore.getState().fetchImages();
      expect(useImagesStore.getState().cursor).toBe('ABC123');
      expect(useImagesStore.getState().hasNext).toBe(true);
    });

    it('extracts the cursor from next as apiClient delivers it, a path', async () => {
      vi.mocked(api.listImages)
        .mockResolvedValueOnce({
          data: { results: testImages, next: '/api/v1/images/?cursor=cD0y', previous: null },
        } as never)
        .mockResolvedValueOnce({ data: { results: [], next: null, previous: null } } as never);
      await useImagesStore.getState().fetchImages();
      await useImagesStore.getState().fetchMore();
      expect(vi.mocked(api.listImages)).toHaveBeenLastCalledWith({ cursor: 'cD0y' });
    });

    it('sends its params as given and remembers them in listParams', async () => {
      vi.mocked(api.listImages).mockResolvedValueOnce({
        data: { results: [], count: 0, next: null, previous: null },
      } as never);
      await useImagesStore.getState().fetchImages({ folder: 'root', search: 'foo' });
      expect(vi.mocked(api.listImages)).toHaveBeenCalledWith({ folder: 'root', search: 'foo' });
      expect(useImagesStore.getState().listParams).toEqual({ folder: 'root', search: 'foo' });
    });

    it('sends no params when called without any', async () => {
      useImagesStore.setState({ listParams: { search: 'stale' } });
      vi.mocked(api.listImages).mockResolvedValueOnce({
        data: { results: [], count: 0, next: null, previous: null },
      } as never);
      await useImagesStore.getState().fetchImages();
      expect(vi.mocked(api.listImages)).toHaveBeenCalledWith({});
      expect(useImagesStore.getState().listParams).toEqual({});
    });

    it('leaves batch mode, so fetchMore pages the image list again', async () => {
      useImagesStore.setState({ activeBatchId: 'batch-9' });
      vi.mocked(api.listImages).mockResolvedValueOnce({
        data: { results: [], count: 0, next: null, previous: null },
      } as never);
      await useImagesStore.getState().fetchImages({ folder: 'root' });
      expect(useImagesStore.getState().activeBatchId).toBeNull();
    });

    it('records a plain failure when the API gives no reason', async () => {
      vi.mocked(api.listImages).mockRejectedValueOnce(new Error('Network Error'));
      await useImagesStore.getState().fetchImages();
      expect(useImagesStore.getState().error).toBe(LIST_FAILED);
      expect(useImagesStore.getState().isLoading).toBe(false);
    });

    it('records the API’s reason', async () => {
      const detail = 'Request was throttled. Expected available in 9 seconds.';
      vi.mocked(api.listImages).mockRejectedValueOnce(refused(429, detail));
      await useImagesStore.getState().fetchImages();
      expect(useImagesStore.getState().error).toBe(detail);
    });

    it('clears the error, and a failed next page, when it asks again', async () => {
      useImagesStore.setState({ error: LIST_FAILED, moreError: LIST_FAILED });
      const pending = deferred();
      vi.mocked(api.listImages).mockReturnValueOnce(pending.promise as never);
      const fetching = useImagesStore.getState().fetchImages();
      expect(useImagesStore.getState().error).toBeNull();
      expect(useImagesStore.getState().moreError).toBeNull();
      pending.reject(new Error('again'));
      await fetching;
    });

    // A failed folder change left the old folder's images and cursor standing.
    describe('when it fails', () => {
      const page = (results: Image[], next: string | null) =>
        ({ data: { results, count: results.length, next, previous: null } }) as never;

      async function loadFolderA() {
        vi.mocked(api.listImages).mockResolvedValueOnce(
          page(testImages, 'http://api/images/?cursor=A2'),
        );
        await useImagesStore.getState().fetchImages({ folder: 'A' });
      }

      it('drops another list’s images and its cursor, so no next page is asked for', async () => {
        await loadFolderA();
        vi.mocked(api.listImages).mockRejectedValueOnce(new Error('Network Error'));
        await useImagesStore.getState().fetchImages({ folder: 'B' });
        const s = useImagesStore.getState();
        expect(s.items).toEqual([]);
        expect(s.hasNext).toBe(false);
        expect(s.cursor).toBeNull();
        expect(s.error).toBe(LIST_FAILED);

        vi.mocked(api.listImages).mockClear();
        await useImagesStore.getState().fetchMore();
        expect(vi.mocked(api.listImages)).not.toHaveBeenCalled();
      });

      it('keeps the images of a refresh of the same list, but asks for no next page', async () => {
        await loadFolderA();
        vi.mocked(api.listImages).mockRejectedValueOnce(new Error('Network Error'));
        // refetchImages sends a copy of the params: the same list by content
        await useImagesStore.getState().refetchImages();
        const s = useImagesStore.getState();
        expect(s.items).toEqual(testImages);
        expect(s.hasNext).toBe(false);
        expect(s.cursor).toBeNull();
        expect(s.error).toBe(LIST_FAILED);
      });

      it('drops a batch’s images when the library list fails', async () => {
        vi.mocked(api.listBatchImages).mockResolvedValueOnce({
          data: {
            results: [wrapAsBatchImage(testImages[0])],
            count: 1,
            next: null,
            previous: null,
          },
        } as never);
        await useImagesStore.getState().fetchBatchImages('b1');
        vi.mocked(api.listImages).mockRejectedValueOnce(new Error('Network Error'));
        await useImagesStore.getState().fetchImages({ folder: 'root' });
        expect(useImagesStore.getState().items).toEqual([]);
      });
    });
  });

  describe('refetchImages', () => {
    it('fetches again with the folder and filters of the last fetchImages', async () => {
      const empty = { data: { results: [], count: 0, next: null, previous: null } } as never;
      vi.mocked(api.listImages).mockResolvedValueOnce(empty).mockResolvedValueOnce(empty);
      await useImagesStore.getState().fetchImages({ folder: 'f-1', content_type: 'image/png' });
      await useImagesStore.getState().refetchImages();
      expect(vi.mocked(api.listImages)).toHaveBeenLastCalledWith({
        folder: 'f-1',
        content_type: 'image/png',
      });
    });
  });

  describe('stale responses', () => {
    function listPage(ids: string[], next: string | null) {
      return {
        data: {
          results: ids.map((id) => makeImage(id)),
          count: ids.length,
          next,
          previous: null,
        },
      } as never;
    }

    function batchPage(ids: string[]) {
      return {
        data: {
          results: ids.map((id) => wrapAsBatchImage(makeImage(id))),
          count: ids.length,
          next: null,
          previous: null,
        },
      } as never;
    }

    it('drops an old fetchMore that resolves after a newer fetchImages(B)', async () => {
      useImagesStore.setState({
        items: [makeImage('a1')],
        hasNext: true,
        cursor: 'A2',
        listParams: { search: 'a' },
      });
      const oldMore = deferred();
      vi.mocked(api.listImages).mockReturnValueOnce(oldMore.promise);
      const more = useImagesStore.getState().fetchMore();

      const pageB = listPage(['b1', 'b2'], 'http://api/images/?cursor=B2');
      vi.mocked(api.listImages).mockResolvedValueOnce(pageB);
      await useImagesStore.getState().fetchImages({ search: 'b' });
      oldMore.resolve(listPage(['a2'], 'http://api/images/?cursor=A3'));
      await more;

      const s = useImagesStore.getState();
      expect(s.items.map((i) => i.id)).toEqual(['b1', 'b2']);
      expect(s.cursor).toBe('B2');
      expect(s.listParams).toEqual({ search: 'b' });
    });

    it('drops an old fetchMore failure after a newer fetchImages', async () => {
      useImagesStore.setState({ hasNext: true, cursor: 'A2', listParams: { search: 'a' } });
      const oldMore = deferred();
      vi.mocked(api.listImages).mockReturnValueOnce(oldMore.promise);
      const more = useImagesStore.getState().fetchMore();

      vi.mocked(api.listImages).mockResolvedValueOnce(listPage(['b1'], null));
      await useImagesStore.getState().fetchImages({ search: 'b' });
      oldMore.reject(new Error('old page failed'));
      await more;

      expect(useImagesStore.getState().error).toBeNull();
      expect(useImagesStore.getState().items.map((i) => i.id)).toEqual(['b1']);
    });

    it('drops a fetchImages response that arrives after reset() (organization change)', async () => {
      const pending = deferred();
      vi.mocked(api.listImages).mockReturnValueOnce(pending.promise);
      const fetching = useImagesStore.getState().fetchImages({ folder: 'root' });
      useImagesStore.getState().reset();
      pending.resolve(listPage(['other-org'], null));
      await fetching;

      expect(useImagesStore.getState().items).toEqual([]);
      expect(useImagesStore.getState().isLoading).toBe(false);
    });

    it('drops a fetchImages failure that arrives after reset()', async () => {
      const pending = deferred();
      vi.mocked(api.listImages).mockReturnValueOnce(pending.promise);
      const fetching = useImagesStore.getState().fetchImages({ folder: 'root' });
      useImagesStore.getState().reset();
      pending.reject(new Error('gone'));
      await fetching;

      expect(useImagesStore.getState().error).toBeNull();
    });

    it('a refetch supersedes an older request for the same folder and filters', async () => {
      const pending = deferred();
      vi.mocked(api.listImages).mockReturnValueOnce(pending.promise);
      const first = useImagesStore.getState().fetchImages({ folder: 'root' });

      vi.mocked(api.listImages).mockResolvedValueOnce(listPage(['fresh'], null));
      await useImagesStore.getState().refetchImages();
      pending.resolve(listPage(['stale'], null));
      await first;

      expect(useImagesStore.getState().items.map((i) => i.id)).toEqual(['fresh']);
    });

    it('drops an image-list response that arrives after a batch view started', async () => {
      const pending = deferred();
      vi.mocked(api.listImages).mockReturnValueOnce(pending.promise);
      const fetching = useImagesStore.getState().fetchImages({ folder: 'root' });

      vi.mocked(api.listBatchImages).mockResolvedValueOnce(batchPage(['in-batch']));
      await useImagesStore.getState().fetchBatchImages('batch-1');
      pending.resolve(listPage(['in-list'], null));
      await fetching;

      expect(useImagesStore.getState().items.map((i) => i.id)).toEqual(['in-batch']);
    });

    it('drops a batch response, or its failure, that arrives after the image list opened', async () => {
      const okLater = deferred();
      const failLater = deferred();
      vi.mocked(api.listBatchImages).mockReturnValueOnce(okLater.promise);
      vi.mocked(api.listBatchImages).mockReturnValueOnce(failLater.promise);
      const first = useImagesStore.getState().fetchBatchImages('batch-1');
      const second = useImagesStore.getState().fetchBatchImages('batch-2');

      vi.mocked(api.listImages).mockResolvedValueOnce(listPage(['in-list'], null));
      await useImagesStore.getState().fetchImages({ folder: 'root' });
      okLater.resolve(batchPage(['in-batch']));
      failLater.reject(new Error('batch failed'));
      await Promise.all([first, second]);

      expect(useImagesStore.getState().items.map((i) => i.id)).toEqual(['in-list']);
      expect(useImagesStore.getState().error).toBeNull();
    });

    it('drops a batch fetchMore that resolves after reset()', async () => {
      useImagesStore.setState({ hasNext: true, cursor: 'c2', activeBatchId: 'batch-9' });
      const pending = deferred();
      vi.mocked(api.listBatchImages).mockReturnValueOnce(pending.promise);
      const more = useImagesStore.getState().fetchMore();
      useImagesStore.getState().reset();
      pending.resolve(batchPage(['late']));
      await more;

      expect(useImagesStore.getState().items).toEqual([]);
    });
  });

  describe('fetchBatchImages', () => {
    it('extracts nested images from batch image rows', async () => {
      const batchImages = testImages.map((img, i) => wrapAsBatchImage(img, i));
      vi.mocked(api.listBatchImages).mockResolvedValueOnce({
        data: { results: batchImages, count: 3, next: null, previous: null },
      } as never);
      await useImagesStore.getState().fetchBatchImages('batch-1');
      expect(useImagesStore.getState().items).toEqual(testImages);
      expect(useImagesStore.getState().activeBatchId).toBe('batch-1');
    });

    it('extracts cursor from next on batch endpoint', async () => {
      vi.mocked(api.listBatchImages).mockResolvedValueOnce({
        data: {
          results: [],
          count: 0,
          next: 'http://api/batches/b1/images/?cursor=NEXT99',
          previous: null,
        },
      } as never);
      await useImagesStore.getState().fetchBatchImages('b1');
      expect(useImagesStore.getState().cursor).toBe('NEXT99');
      expect(useImagesStore.getState().hasNext).toBe(true);
    });

    it('records error message on failure', async () => {
      vi.mocked(api.listBatchImages).mockRejectedValueOnce(new Error('batch list fail'));
      await useImagesStore.getState().fetchBatchImages('b1');
      expect(useImagesStore.getState().error).toBe(LIST_FAILED);
      expect(useImagesStore.getState().isLoading).toBe(false);
    });

    it('drops the library’s images when the batch fails to load', async () => {
      vi.mocked(api.listImages).mockResolvedValueOnce({
        data: { results: testImages, count: 3, next: 'http://api/?cursor=X', previous: null },
      } as never);
      await useImagesStore.getState().fetchImages({ folder: 'root' });
      vi.mocked(api.listBatchImages).mockRejectedValueOnce(new Error('batch list fail'));
      await useImagesStore.getState().fetchBatchImages('b1');
      const s = useImagesStore.getState();
      expect(s.items).toEqual([]);
      expect(s.hasNext).toBe(false);
      expect(s.cursor).toBeNull();
    });

    it('keeps the batch’s images when a refresh of the same batch fails', async () => {
      vi.mocked(api.listBatchImages).mockResolvedValueOnce({
        data: { results: [wrapAsBatchImage(testImages[0])], count: 1, next: null, previous: null },
      } as never);
      await useImagesStore.getState().fetchBatchImages('b1');
      vi.mocked(api.listBatchImages).mockRejectedValueOnce(new Error('batch list fail'));
      await useImagesStore.getState().fetchBatchImages('b1');
      expect(useImagesStore.getState().items).toEqual([testImages[0]]);
      expect(useImagesStore.getState().error).toBe(LIST_FAILED);
    });
  });

  describe('fetchMore', () => {
    it('is a no-op when hasNext is false', async () => {
      useImagesStore.setState({ hasNext: false, cursor: 'X' });
      await useImagesStore.getState().fetchMore();
      expect(vi.mocked(api.listImages)).not.toHaveBeenCalled();
    });

    it('is a no-op when cursor is null', async () => {
      useImagesStore.setState({ hasNext: true, cursor: null });
      await useImagesStore.getState().fetchMore();
      expect(vi.mocked(api.listImages)).not.toHaveBeenCalled();
    });

    it('is a no-op when already loading', async () => {
      useImagesStore.setState({ hasNext: true, cursor: 'X', isLoading: true });
      await useImagesStore.getState().fetchMore();
      expect(vi.mocked(api.listImages)).not.toHaveBeenCalled();
    });

    it('appends to items when activeBatchId is null', async () => {
      useImagesStore.setState({
        items: [testImages[0]],
        hasNext: true,
        cursor: 'cur',
        activeBatchId: null,
      });
      vi.mocked(api.listImages).mockResolvedValueOnce({
        data: { results: [testImages[1], testImages[2]], count: 3, next: null, previous: null },
      } as never);
      await useImagesStore.getState().fetchMore();
      expect(useImagesStore.getState().items.map((i) => i.id)).toEqual(['img-1', 'img-2', 'img-3']);
      expect(useImagesStore.getState().hasNext).toBe(false);
    });

    it('sends the folder and filters again with the next cursor', async () => {
      useImagesStore.setState({
        items: [testImages[0]],
        hasNext: true,
        cursor: 'cur',
        activeBatchId: null,
        listParams: { folder: 'root', search: 'cat', tags: '1,2', cursor: 'old' },
      });
      vi.mocked(api.listImages).mockResolvedValueOnce({
        data: { results: [testImages[1]], count: 2, next: null, previous: null },
      } as never);
      await useImagesStore.getState().fetchMore();
      expect(vi.mocked(api.listImages)).toHaveBeenCalledWith({
        folder: 'root',
        search: 'cat',
        tags: '1,2',
        cursor: 'cur',
      });
    });

    it('appends batch images when activeBatchId is set', async () => {
      useImagesStore.setState({
        items: [testImages[0]],
        hasNext: true,
        cursor: 'cur',
        activeBatchId: 'batch-9',
      });
      vi.mocked(api.listBatchImages).mockResolvedValueOnce({
        data: {
          results: [wrapAsBatchImage(testImages[1])],
          count: 2,
          next: 'http://api?cursor=next2',
          previous: null,
        },
      } as never);
      await useImagesStore.getState().fetchMore();
      expect(useImagesStore.getState().items.map((i) => i.id)).toEqual(['img-1', 'img-2']);
      expect(useImagesStore.getState().cursor).toBe('next2');
    });

    it('records its failure apart from the list’s, keeping the pages and the cursor', async () => {
      useImagesStore.setState({
        items: [testImages[0]],
        hasNext: true,
        cursor: 'cur',
        activeBatchId: null,
      });
      vi.mocked(api.listImages).mockRejectedValueOnce(refused(503, 'Service unavailable.'));
      await useImagesStore.getState().fetchMore();
      const s = useImagesStore.getState();
      expect(s.moreError).toBe('Service unavailable.');
      expect(s.error).toBeNull();
      expect(s.items).toEqual([testImages[0]]);
      expect(s.hasNext).toBe(true);
      expect(s.cursor).toBe('cur');
      expect(s.isLoading).toBe(false);
    });

    it('keeps its failure while it asks again, and clears it only once the page arrives', async () => {
      useImagesStore.setState({
        items: [testImages[0]],
        hasNext: true,
        cursor: 'cur',
        activeBatchId: null,
        moreError: LIST_FAILED,
      });
      const pending = deferred();
      vi.mocked(api.listImages).mockReturnValueOnce(pending.promise as never);
      const fetching = useImagesStore.getState().fetchMore();
      expect(useImagesStore.getState().moreError).toBe(LIST_FAILED);
      pending.resolve({
        data: { results: [testImages[1]], count: 2, next: null, previous: null },
      } as never);
      await fetching;
      expect(useImagesStore.getState().moreError).toBeNull();
      expect(useImagesStore.getState().items).toEqual([testImages[0], testImages[1]]);
    });
  });

  // ── Expiring image links ───────────────────────────────────────

  describe('linksFetchedAt', () => {
    it('is stamped when a list or a batch arrives, and cleared by reset()', async () => {
      const before = Date.now();
      vi.mocked(api.listImages).mockResolvedValueOnce({
        data: { results: testImages, count: 3, next: null, previous: null },
      } as never);
      await useImagesStore.getState().fetchImages();
      expect(useImagesStore.getState().linksFetchedAt).toBeGreaterThanOrEqual(before);

      useImagesStore.setState({ linksFetchedAt: null });
      vi.mocked(api.listBatchImages).mockResolvedValueOnce({
        data: { results: [], count: 0, next: null, previous: null },
      } as never);
      await useImagesStore.getState().fetchBatchImages('b1');
      expect(useImagesStore.getState().linksFetchedAt).toBeGreaterThanOrEqual(before);

      useImagesStore.getState().reset();
      expect(useImagesStore.getState().linksFetchedAt).toBeNull();
    });

    it('keeps the first page as the oldest when fetchMore adds a younger one', async () => {
      useImagesStore.setState({
        items: [testImages[0]],
        hasNext: true,
        cursor: 'c',
        linksFetchedAt: 42,
      });
      vi.mocked(api.listImages).mockResolvedValueOnce({
        data: { results: [testImages[1]], count: 2, next: null, previous: null },
      } as never);
      await useImagesStore.getState().fetchMore();
      expect(useImagesStore.getState().linksFetchedAt).toBe(42);
    });
  });

  // ── Thumbnails still being made (usePendingThumbnails) ─────────

  describe('replaceImage', () => {
    it('puts a changed image in its place, and touches nothing else', () => {
      useImagesStore.setState({ items: [makeImage('a'), makeImage('b'), makeImage('c')] });
      const changed = { ...makeImage('b'), filename: 'renamed.jpg' };
      useImagesStore.getState().replaceImage(changed);
      expect(useImagesStore.getState().items.map((i) => i.filename)).toEqual([
        makeImage('a').filename,
        'renamed.jpg',
        makeImage('c').filename,
      ]);
    });

    it('ignores an image the list does not hold, keeping the very same state', () => {
      useImagesStore.setState({ items: [makeImage('a')] });
      const before = useImagesStore.getState().items;
      useImagesStore.getState().replaceImage(makeImage('elsewhere'));
      expect(useImagesStore.getState().items).toBe(before);
    });
  });

  describe('applyThumbnails', () => {
    it('copies the thumbnails and the size into loaded images by id, and nothing else', () => {
      const [a, b] = testImages;
      useImagesStore.setState({ items: [a, b], selectedIds: new Set(['img-2']) });
      const fresh = {
        ...b,
        filename: 'renamed-elsewhere.jpg',
        file_url: 'b-file',
        thumbnail_url: 'b-400',
        thumbnails: { '96': 'b-96', '200': 'b-200', '400': 'b-400' },
        width: 6000,
        height: 4000,
      };
      useImagesStore.getState().applyThumbnails([fresh, makeImage('not-loaded')]);

      const [first, second] = useImagesStore.getState().items;
      expect(first).toBe(a);
      expect(second).toMatchObject({
        file_url: 'b-file',
        thumbnail_url: 'b-400',
        thumbnails: { '96': 'b-96', '200': 'b-200', '400': 'b-400' },
        width: 6000,
        height: 4000,
        filename: b.filename,
      });
      expect(useImagesStore.getState().selectedIds).toEqual(new Set(['img-2']));
    });

    it('leaves the list untouched when none of the ids is loaded', () => {
      useImagesStore.setState({ items: testImages });
      const before = useImagesStore.getState().items;
      useImagesStore.getState().applyThumbnails([makeImage('elsewhere')]);
      expect(useImagesStore.getState().items).toBe(before);
    });
  });

  describe('refreshLinks', () => {
    const refresh = () => useImagesStore.getState().refreshLinks();
    const state = () => useImagesStore.getState();
    const expiredStamp = () => Date.now() - LINK_LIFETIME_MS;

    function withUrl(image: Image, url: string): Image {
      return {
        ...image,
        file_url: url,
        thumbnail_url: url,
        thumbnails: { '96': `${url}-96`, '200': null, '400': url },
      };
    }

    function pageOf(images: Image[], next: string | null) {
      return { data: { results: images, count: images.length, next, previous: null } } as never;
    }

    function batchPageOf(images: Image[], next: string | null) {
      const results = images.map((image) => wrapAsBatchImage(image));
      return { data: { results, count: results.length, next, previous: null } } as never;
    }

    it('does nothing while the links are younger than their lifetime', async () => {
      useImagesStore.setState({ items: testImages, linksFetchedAt: Date.now() });
      await refresh();
      expect(api.listImages).not.toHaveBeenCalled();
    });

    it('does nothing before a list has loaded, or for an empty one', async () => {
      useImagesStore.setState({ items: testImages, linksFetchedAt: null });
      await refresh();
      useImagesStore.setState({ items: [], linksFetchedAt: expiredStamp() });
      await refresh();
      expect(api.listImages).not.toHaveBeenCalled();
    });

    it('fetches the loaded pages again and copies the fresh links in by id', async () => {
      const [a, b, c] = testImages;
      useImagesStore.setState({
        items: [a, b, c],
        selectedIds: new Set(['img-2']),
        listParams: { folder: 'f-1' },
        cursor: 'C4',
        hasNext: true,
        linksFetchedAt: expiredStamp(),
      });
      const first = pageOf([withUrl(a, 'a-new'), withUrl(b, 'b-new')], 'http://api/?cursor=P2');
      const second = pageOf([withUrl(c, 'c-new')], 'http://api/?cursor=P3');
      vi.mocked(api.listImages).mockResolvedValueOnce(first).mockResolvedValueOnce(second);
      const before = Date.now();
      await refresh();

      // Two pages cover the three loaded images, so the third page isn't asked for.
      expect(api.listImages).toHaveBeenCalledTimes(2);
      expect(api.listImages).toHaveBeenNthCalledWith(1, { folder: 'f-1' });
      expect(api.listImages).toHaveBeenNthCalledWith(2, { folder: 'f-1', cursor: 'P2' });
      const s = state();
      expect(s.items.map((i) => i.file_url)).toEqual(['a-new', 'b-new', 'c-new']);
      expect(s.cursor).toBe('C4');
      expect(s.hasNext).toBe(true);
      expect(s.selectedIds).toEqual(new Set(['img-2']));
      expect(s.isLoading).toBe(false);
      expect(s.linksFetchedAt).toBeGreaterThanOrEqual(before);
    });

    it('keeps images the fresh pages lack, and images appended meanwhile', async () => {
      const [a, b, c] = testImages;
      useImagesStore.setState({ items: [a, b], linksFetchedAt: expiredStamp() });
      const pending = deferred();
      vi.mocked(api.listImages).mockReturnValueOnce(pending.promise);
      const refreshing = refresh();
      // A fetchMore lands while the refresh runs.
      useImagesStore.setState((s) => ({ items: [...s.items, c] }));
      pending.resolve(pageOf([withUrl(b, 'b-new')], null));
      await refreshing;

      const s = state();
      expect(s.items.map((i) => i.id)).toEqual(['img-1', 'img-2', 'img-3']);
      expect(s.items.map((i) => i.file_url)).toEqual([null, 'b-new', null]);
    });

    it('copies only the links, and only into images no newer fetch has replaced', async () => {
      const [a, b] = testImages;
      useImagesStore.setState({
        items: [a, b],
        activeBatchId: 'batch-9',
        linksFetchedAt: expiredStamp(),
      });
      const pending = deferred();
      vi.mocked(api.listBatchImages).mockReturnValueOnce(pending.promise);
      const refreshing = refresh();
      // A refetch of the same batch (a rename) lands first: same guard, newer image.
      const renamed = { ...a, filename: 'renamed.jpg', file_url: 'a-current' };
      useImagesStore.setState({ items: [renamed, b] });
      const lateB = { ...withUrl(b, 'b-new'), filename: 'late.jpg' };
      pending.resolve(batchPageOf([withUrl(a, 'a-late'), lateB], null));
      await refreshing;

      const [first, second] = state().items;
      expect(first).toBe(renamed);
      expect(second.file_url).toBe('b-new');
      expect(second.thumbnail_url).toBe('b-new');
      expect(second.thumbnails).toEqual({ '96': 'b-new-96', '200': null, '400': 'b-new' });
      expect(second.filename).toBe(b.filename);
    });

    it('pages on until it finds every loaded image when new ones arrived at the head', async () => {
      const [a, b] = testImages;
      useImagesStore.setState({ items: [a, b], linksFetchedAt: expiredStamp() });
      const head = pageOf([makeImage('newcomer'), withUrl(a, 'a-new')], 'http://api/?cursor=P2');
      const next = pageOf([withUrl(b, 'b-new'), makeImage('older')], 'http://api/?cursor=P3');
      vi.mocked(api.listImages).mockResolvedValueOnce(head).mockResolvedValueOnce(next);
      await refresh();

      // Counting results would have stopped after the first page; counting found ids goes on.
      expect(api.listImages).toHaveBeenCalledTimes(2);
      expect(state().items.map((i) => i.file_url)).toEqual(['a-new', 'b-new']);
      // The list keeps what was loaded: the newcomer isn't added.
      expect(state().items.map((i) => i.id)).toEqual(['img-1', 'img-2']);
    });

    it('stops after the pages the loaded images fill plus two when some are gone', async () => {
      // The loaded image was deleted elsewhere: no page holds it, and every page has a next one.
      useImagesStore.setState({ items: [testImages[0]], linksFetchedAt: expiredStamp() });
      for (let i = 0; i < 3; i++) {
        const page = pageOf([makeImage(`other-${i}`)], `http://api/?cursor=P${i + 2}`);
        vi.mocked(api.listImages).mockResolvedValueOnce(page);
      }
      await refresh();

      // One loaded image fills one page of 50, so 1 + 2 pages at most.
      expect(api.listImages).toHaveBeenCalledTimes(3);
      expect(state().items[0]).toBe(testImages[0]);
    });

    it('makes one request however many images fail at once, and none once refreshed', async () => {
      useImagesStore.setState({ items: testImages, linksFetchedAt: expiredStamp() });
      vi.mocked(api.listImages).mockResolvedValueOnce(pageOf(testImages, null));
      await Promise.all([refresh(), refresh(), refresh()]);
      expect(api.listImages).toHaveBeenCalledTimes(1);

      // An image that still fails is broken for another reason: no second refresh.
      await refresh();
      expect(api.listImages).toHaveBeenCalledTimes(1);
    });

    it('refreshes a batch through the batch endpoint, page by page', async () => {
      const [a, b] = testImages;
      useImagesStore.setState({
        items: [a, b],
        activeBatchId: 'batch-9',
        linksFetchedAt: expiredStamp(),
      });
      vi.mocked(api.listBatchImages)
        .mockResolvedValueOnce(batchPageOf([withUrl(a, 'a-new')], 'http://api/?cursor=B2'))
        .mockResolvedValueOnce(batchPageOf([withUrl(b, 'b-new')], null));
      await refresh();

      expect(api.listImages).not.toHaveBeenCalled();
      expect(api.listBatchImages).toHaveBeenNthCalledWith(1, 'batch-9', undefined);
      expect(api.listBatchImages).toHaveBeenNthCalledWith(2, 'batch-9', { cursor: 'B2' });
      expect(state().items.map((i) => i.file_url)).toEqual(['a-new', 'b-new']);
    });

    it('drops a refresh that resolves after reset() (organization change)', async () => {
      useImagesStore.setState({ items: testImages, linksFetchedAt: expiredStamp() });
      const pending = deferred();
      vi.mocked(api.listImages).mockReturnValueOnce(pending.promise);
      const refreshing = refresh();
      useImagesStore.getState().reset();
      pending.resolve(pageOf([withUrl(testImages[0], 'late')], null));
      await refreshing;

      expect(state().items).toEqual([]);
      expect(state().linksFetchedAt).toBeNull();
    });

    it('lets the next failing image try again after a failed refresh', async () => {
      const stamp = expiredStamp();
      useImagesStore.setState({ items: testImages, linksFetchedAt: stamp });
      vi.mocked(api.listImages).mockRejectedValueOnce(new Error('offline'));
      await refresh();
      expect(state().linksFetchedAt).toBe(stamp);
      expect(state().error).toBeNull();

      vi.mocked(api.listImages).mockResolvedValueOnce(pageOf(testImages, null));
      await refresh();
      expect(api.listImages).toHaveBeenCalledTimes(2);
    });

    it('ignores a failed refresh once a newer list has loaded', async () => {
      useImagesStore.setState({
        items: testImages,
        listParams: { folder: 'f-1' },
        linksFetchedAt: expiredStamp(),
      });
      const pending = deferred();
      vi.mocked(api.listImages).mockReturnValueOnce(pending.promise);
      const refreshing = refresh();
      vi.mocked(api.listImages).mockResolvedValueOnce(pageOf([testImages[0]], null));
      await useImagesStore.getState().fetchImages({ folder: 'f-2' });
      const stamp = state().linksFetchedAt;
      pending.reject(new Error('late failure'));
      await refreshing;

      expect(state().linksFetchedAt).toBe(stamp);
      expect(state().items.map((i) => i.id)).toEqual(['img-1']);
      expect(state().error).toBeNull();
    });
  });

  // ── The selection follows the list ────────────────

  describe('selection and the list it belongs to', () => {
    const page = (ids: string[]) =>
      ({
        data: { results: ids.map(makeImage), count: ids.length, next: null, previous: null },
      }) as never;
    const batchPage = (ids: string[]) =>
      ({
        data: {
          results: ids.map((id) => wrapAsBatchImage(makeImage(id))),
          count: ids.length,
          next: null,
          previous: null,
        },
      }) as never;
    const selected = () => [...useImagesStore.getState().selectedIds].sort();

    it('shownSelection keeps only shown ids, in list order', () => {
      expect(shownSelection(testImages, new Set(['img-3', 'gone', 'img-1']))).toEqual([
        'img-1',
        'img-3',
      ]);
      expect(shownSelection(testImages, new Set())).toEqual([]);
    });

    it('deselect drops the given ids and keeps the rest', () => {
      useImagesStore.setState({ selectedIds: new Set(['a', 'b', 'c']) });
      useImagesStore.getState().deselect(['b', 'missing']);
      expect(selected()).toEqual(['a', 'c']);
    });

    it('a new folder or filter drops selected images it no longer shows', async () => {
      useImagesStore.setState({ selectedIds: new Set(['img-1', 'img-2']) });
      vi.mocked(api.listImages).mockResolvedValueOnce(page(['img-2', 'img-3']));
      await useImagesStore.getState().fetchImages({ search: 'x' });
      expect(selected()).toEqual(['img-2']);
    });

    it('opening a batch clears the library selection at once', async () => {
      useImagesStore.setState({ selectedIds: new Set(['img-1']), activeBatchId: null });
      vi.mocked(api.listBatchImages).mockResolvedValueOnce(batchPage(['img-9']));
      const loading = useImagesStore.getState().fetchBatchImages('batch-1');
      expect(selected()).toEqual([]);
      await loading;
      expect(selected()).toEqual([]);
    });

    it('refetching the same batch keeps the selection of images still in it', async () => {
      useImagesStore.setState({ selectedIds: new Set(['img-1', 'img-2']), activeBatchId: 'b1' });
      vi.mocked(api.listBatchImages).mockResolvedValueOnce(batchPage(['img-1']));
      await useImagesStore.getState().fetchBatchImages('b1');
      expect(selected()).toEqual(['img-1']);
    });

    it('leaving a batch for the library clears its selection at once', async () => {
      useImagesStore.setState({ selectedIds: new Set(['img-1']), activeBatchId: 'b1' });
      vi.mocked(api.listImages).mockResolvedValueOnce(page(['img-1']));
      const loading = useImagesStore.getState().fetchImages({});
      expect(selected()).toEqual([]);
      await loading;
    });
  });
});
