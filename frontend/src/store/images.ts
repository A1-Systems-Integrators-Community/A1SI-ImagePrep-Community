// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { create } from 'zustand';
import type { Image } from '@/types';
import { listImages, listBatchImages, type ImageListParams } from '@/api/endpoints';
import { apiErrorDetail } from '@/utils/apiError';
import { linksMayHaveExpired } from '@/utils/imageLinks';
import { extractCursor } from '@/utils/pagination';

/** What a failed list request tells the user: the API's `detail`, else this. */
const LIST_FAILED = 'The request failed. Try again in a moment.';

function listError(err: unknown): string {
  return apiErrorDetail(err) ?? LIST_FAILED;
}

/** Where the loaded `items` came from: an image list (its folder and filters) or a batch. */
type ListSource = { kind: 'list'; params: ImageListParams } | { kind: 'batch'; batchId: string };

/** The same folder and filters: `refetchImages` sends a copy of the params, so not the same object. */
function sameParams(a: ImageListParams, b: ImageListParams): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof ImageListParams>;
  return [...keys].every((key) => a[key] === b[key]);
}

function sameSource(a: ListSource | null, b: ListSource): boolean {
  if (a?.kind === 'list' && b.kind === 'list') return sameParams(a.params, b.params);
  if (a?.kind === 'batch' && b.kind === 'batch') return a.batchId === b.batchId;
  return false;
}

/** The API's page size for the image and batch-image lists (`PAGE_SIZE` in the engine's `library-api/src/pagination.ts`; no page_size parameter). */
const PAGE_SIZE = 50;

interface ImagePage {
  results: Image[];
  next: string | null;
}

/** A page of the image list (with its folder and filters) or of a batch's images, from `cursor` on. */
async function fetchPage(
  listParams: ImageListParams,
  batchId: string | null,
  cursor: string | null,
): Promise<ImagePage> {
  if (batchId) {
    const { data } = await listBatchImages(batchId, cursor ? { cursor } : undefined);
    return { results: data.results.map((bi) => bi.image), next: data.next };
  }
  const { data } = await listImages(cursor ? { ...listParams, cursor } : listParams);
  return data;
}

/**
 * The selected ids the list shows, in list order. The selection is global and survives a new list,
 * so every action on "the selection" uses this: never an id the user can't see.
 */
export function shownSelection(items: Image[], selected: Set<string>): string[] {
  if (selected.size === 0) return [];
  return items.filter((image) => selected.has(image.id)).map((image) => image.id);
}

/** The selection, keeping only images a new list shows. */
function keepShown(selected: Set<string>, shown: Image[]): Set<string> {
  if (selected.size === 0) return selected;
  return new Set(shownSelection(shown, selected));
}

interface ImagesState {
  items: Image[];
  selectedIds: Set<string>;
  /**
   * The folder and filters of the last `fetchImages`. `fetchMore` and `refetchImages` send them
   * again, so the next page and a refresh keep the same folder and filters.
   */
  listParams: ImageListParams;
  /**
   * How long the whole list is, as the API counted it with the last page; null for a batch's images
   * (its `image_count` says) and before a list arrives. `items` holds only the pages loaded.
   */
  total: number | null;
  cursor: string | null;
  hasNext: boolean;
  isLoading: boolean;
  /**
   * Why the last list request (`fetchImages`, `refetchImages`, `fetchBatchImages`) failed, in the
   * user's words (the API's `detail` when it has one); the next one clears it.
   */
  error: string | null;
  /**
   * Why the last `fetchMore` failed, the same way. The loaded pages stay; only a `fetchMore` that
   * succeeds (or a new list) clears it, and infinite scroll waits while it stands.
   */
  moreError: string | null;
  /** Where `items` came from, so a failed request for another list doesn't leave them standing. */
  itemsFrom: ListSource | null;
  activeBatchId: string | null;
  /**
   * When the first page of the current list arrived (ms since the epoch), so the age of its oldest image links;
   * null before a list loads.
   */
  linksFetchedAt: number | null;

  fetchImages: (params?: ImageListParams) => Promise<void>;
  refetchImages: () => Promise<void>;
  fetchBatchImages: (batchId: string, params?: { cursor?: string }) => Promise<void>;
  fetchMore: () => Promise<void>;
  /** For an image's `onError`: fetches the loaded pages again once their links may have expired. */
  refreshLinks: () => Promise<void>;
  /**
   * Copy fresher copies' thumbnails (and the size some images learn with them) into the loaded
   * images with the same id; ids not loaded change nothing (`usePendingThumbnails`).
   */
  applyThumbnails: (fresh: Image[]) => void;
  /** Put a changed image (its tags, its score) in the loaded list in place of the one with its id. */
  replaceImage: (image: Image) => void;
  selectImage: (id: string) => void;
  toggleSelection: (id: string) => void;
  selectAll: () => void;
  clearSelection: () => void;
  /** Drop these ids from the selection (after they were deleted). */
  deselect: (ids: string[]) => void;
  selectRange: (startId: string, endId: string) => void;
  reset: () => void;
}

/**
 * A failed list request. No next page can be asked for (the cursor was another list's), and the
 * loaded images stay only if they are that same list (a refresh): after a failed folder change,
 * the old folder's images must not stand under the new breadcrumb.
 */
function failedList(state: ImagesState, source: ListSource, err: unknown): Partial<ImagesState> {
  return {
    error: listError(err),
    isLoading: false,
    hasNext: false,
    cursor: null,
    ...(sameSource(state.itemsFrom, source)
      ? {}
      : { items: [], total: null, itemsFrom: null, linksFetchedAt: null }),
  };
}

const initialState = {
  items: [] as Image[],
  selectedIds: new Set<string>(),
  listParams: {} as ImageListParams,
  total: null as number | null,
  cursor: null as string | null,
  hasNext: false,
  isLoading: false,
  error: null as string | null,
  moreError: null as string | null,
  itemsFrom: null as ListSource | null,
  activeBatchId: null as string | null,
  linksFetchedAt: null as number | null,
};

export const useImagesStore = create<ImagesState>((set, get) => ({
  ...initialState,

  // Stale responses are dropped: every list request remembers the `listParams` object (and batch)
  // it was made for, and applies its result only if that is still the current one. A newer
  // fetchImages, a refetch (which sets a fresh object), a batch view or reset() all supersede it.
  fetchImages: async (params = {}) => {
    // Leaving a batch view: its selection belongs to the batch, so it goes at once.
    const leavingBatch = get().activeBatchId !== null;
    set({
      isLoading: true,
      error: null,
      moreError: null,
      listParams: params,
      activeBatchId: null,
      ...(leavingBatch ? { selectedIds: new Set<string>() } : {}),
    });
    const isCurrent = () => get().listParams === params && get().activeBatchId === null;
    try {
      const { data } = await listImages(params);
      if (!isCurrent()) return;
      set({
        items: data.results,
        // A new folder or filter hides images: they leave the selection.
        selectedIds: keepShown(get().selectedIds, data.results),
        hasNext: data.next !== null,
        cursor: extractCursor(data.next),
        total: data.count ?? null,
        isLoading: false,
        itemsFrom: { kind: 'list', params },
        linksFetchedAt: Date.now(),
      });
    } catch (err) {
      if (!isCurrent()) return;
      set((state) => failedList(state, { kind: 'list', params }, err));
    }
  },

  refetchImages: () => get().fetchImages({ ...get().listParams }),

  fetchBatchImages: async (batchId, params) => {
    // Another batch (or the library before it): the old selection goes at once.
    const otherList = get().activeBatchId !== batchId;
    set({
      isLoading: true,
      error: null,
      moreError: null,
      activeBatchId: batchId,
      ...(otherList ? { selectedIds: new Set<string>() } : {}),
    });
    const isCurrent = () => get().activeBatchId === batchId;
    try {
      const { data } = await listBatchImages(batchId, params);
      if (!isCurrent()) return;
      // BatchImage has nested image objects -- extract them
      const images = data.results.map((bi) => bi.image);
      set({
        items: images,
        selectedIds: keepShown(get().selectedIds, images),
        hasNext: data.next !== null,
        cursor: extractCursor(data.next),
        total: null,
        isLoading: false,
        itemsFrom: { kind: 'batch', batchId },
        linksFetchedAt: Date.now(),
      });
    } catch (err) {
      if (!isCurrent()) return;
      set((state) => failedList(state, { kind: 'batch', batchId }, err));
    }
  },

  fetchMore: async () => {
    const { cursor, hasNext, isLoading, activeBatchId, listParams } = get();
    if (!hasNext || isLoading || !cursor) return;
    set({ isLoading: true });
    const isCurrent = () =>
      get().listParams === listParams && get().activeBatchId === activeBatchId;
    try {
      if (activeBatchId) {
        const { data } = await listBatchImages(activeBatchId, { cursor });
        if (!isCurrent()) return;
        const images = data.results.map((bi) => bi.image);
        set((state) => ({
          items: [...state.items, ...images],
          hasNext: data.next !== null,
          cursor: extractCursor(data.next),
          isLoading: false,
          moreError: null,
        }));
      } else {
        // The cursor encodes only the position: the folder and filters must be sent again.
        const { data } = await listImages({ ...listParams, cursor });
        if (!isCurrent()) return;
        set((state) => ({
          items: [...state.items, ...data.results],
          total: data.count ?? state.total,
          hasNext: data.next !== null,
          cursor: extractCursor(data.next),
          isLoading: false,
          moreError: null,
        }));
      }
    } catch (err) {
      if (!isCurrent()) return;
      // The loaded pages and the cursor stay, so Retry asks for the same next page.
      set({ moreError: listError(err), isLoading: false });
    }
  },

  // Image links expire 60-75 minutes after their page arrived (`utils/imageLinks.ts`). Once the oldest may have,
  // the first image that fails fetches the list again from the top and copies the fresh links into the loaded
  // images, so the order, the cursor, the scroll position and the selection stay. It claims the refresh by
  // restamping `linksFetchedAt` at once: images failing meanwhile, or while the links are young (broken for another
  // reason), change nothing, so a stale page makes one refresh and a broken image never loops. A failed refresh
  // gives the old stamp back, so the next image that fails tries again.
  // - It pages until it has found every loaded id, since images added at the head push the loaded ones down, and
  //   stops after the pages the loaded items fill plus two, since deleted images are never found.
  // - It copies only the links (`file_url`, `thumbnail_url`, `thumbnails`), and only into images that are still the
  //   objects it started from: a refetch of the same batch (rename, delete) keeps the guard below but brings newer
  //   images, which win.
  refreshLinks: async () => {
    const { items, listParams, activeBatchId, linksFetchedAt } = get();
    const claimedAt = Date.now();
    if (items.length === 0 || !linksMayHaveExpired(linksFetchedAt, claimedAt)) return;
    set({ linksFetchedAt: claimedAt });
    const isCurrent = () =>
      get().listParams === listParams && get().activeBatchId === activeBatchId;
    const claimed = new Set(items);
    const loadedIds = new Set(items.map((image) => image.id));
    const maxPages = Math.ceil(items.length / PAGE_SIZE) + 2;
    try {
      const fresh = new Map<string, Image>();
      let cursor: string | null = null;
      let pages = 0;
      do {
        const page: ImagePage = await fetchPage(listParams, activeBatchId, cursor);
        if (!isCurrent()) return;
        pages += 1;
        for (const image of page.results) {
          if (loadedIds.has(image.id)) fresh.set(image.id, image);
        }
        cursor = extractCursor(page.next);
      } while (cursor && fresh.size < loadedIds.size && pages < maxPages);
      set((state) => ({
        items: state.items.map((image) => {
          const update = claimed.has(image) ? fresh.get(image.id) : undefined;
          return update
            ? {
                ...image,
                file_url: update.file_url,
                thumbnail_url: update.thumbnail_url,
                thumbnails: update.thumbnails,
              }
            : image;
        }),
      }));
    } catch {
      if (isCurrent() && get().linksFetchedAt === claimedAt) set({ linksFetchedAt });
    }
  },

  applyThumbnails: (fresh) =>
    set((state) => {
      const byId = new Map(fresh.map((image) => [image.id, image]));
      if (!state.items.some((image) => byId.has(image.id))) return state;
      return {
        items: state.items.map((image) => {
          const update = byId.get(image.id);
          return update
            ? {
                ...image,
                file_url: update.file_url,
                thumbnail_url: update.thumbnail_url,
                thumbnails: update.thumbnails,
                width: update.width,
                height: update.height,
              }
            : image;
        }),
      };
    }),

  replaceImage: (image) =>
    set((state) =>
      state.items.some((one) => one.id === image.id)
        ? { items: state.items.map((one) => (one.id === image.id ? image : one)) }
        : state,
    ),

  selectImage: (id) =>
    set((state) => {
      const next = new Set(state.selectedIds);
      next.add(id);
      return { selectedIds: next };
    }),

  toggleSelection: (id) =>
    set((state) => {
      const next = new Set(state.selectedIds);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return { selectedIds: next };
    }),

  selectAll: () =>
    set((state) => ({
      selectedIds: new Set(state.items.map((img) => img.id)),
    })),

  clearSelection: () => set({ selectedIds: new Set() }),

  deselect: (ids) =>
    set((state) => {
      const next = new Set(state.selectedIds);
      for (const id of ids) next.delete(id);
      return { selectedIds: next };
    }),

  selectRange: (startId, endId) =>
    set((state) => {
      const startIdx = state.items.findIndex((img) => img.id === startId);
      const endIdx = state.items.findIndex((img) => img.id === endId);
      if (startIdx === -1 || endIdx === -1) return state;
      const low = Math.min(startIdx, endIdx);
      const high = Math.max(startIdx, endIdx);
      const next = new Set(state.selectedIds);
      for (let i = low; i <= high; i++) {
        next.add(state.items[i].id);
      }
      return { selectedIds: next };
    }),

  // Fresh objects, so a request still in flight (at a lock) never matches them.
  reset: () => set({ ...initialState, selectedIds: new Set(), listParams: {} }),
}));
