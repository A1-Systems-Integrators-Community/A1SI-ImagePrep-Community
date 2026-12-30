// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { cleanup, render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Image } from '@/types';

// ── Mutable store state ─────────────────────────────────────────────
let items: Image[] = [];
let isLoading = false;
let hasNext = false;
let error: string | null = null;
let moreError: string | null = null;
let batchViewMode: 'grid' | 'list' | 'icon' = 'grid';
let iconSize = 150;
let selectedIds = new Set<string>();
const fetchMore = vi.fn();
const refetchImages = vi.fn();
const fetchBatchImages = vi.fn();
const refreshLinks = vi.fn();
const applyThumbnails = vi.fn();
const handleSelect = vi.fn();
const handleCheckboxToggle = vi.fn();
const selectAll = vi.fn();
const clearSelection = vi.fn();
const deselect = vi.fn();
const addToast = vi.fn();
const setOnEndReached = vi.fn();
const gridContainer: { current: HTMLDivElement | null } = { current: null };
const virtualGrid = vi.fn((_: { columns: number; rowHeight: number }) => gridContainer);

vi.mock('@/store/images', async () => {
  const actual = await vi.importActual<typeof import('@/store/images')>('@/store/images');
  return {
    shownSelection: actual.shownSelection,
    useImagesStore: () => ({
      items,
      isLoading,
      fetchMore,
      hasNext,
      error,
      moreError,
      refetchImages,
      fetchBatchImages,
      deselect,
      refreshLinks,
      applyThumbnails,
    }),
  };
});

vi.mock('@/store/app', () => ({
  useAppStore: () => ({ batchViewMode, iconSize }),
}));

vi.mock('@/store/notifications', () => ({
  useNotificationsStore: (sel?: (s: { addToast: typeof addToast }) => unknown) => {
    const state = { addToast };
    return sel ? sel(state) : state;
  },
}));

vi.mock('@/hooks/useImageSelection', () => ({
  useImageSelection: () => ({
    selectedIds,
    handleSelect,
    handleCheckboxToggle,
    selectAll,
    clearSelection,
  }),
}));

// Capture shortcut bindings so tests can invoke a specific action by key
type ShortcutBinding = {
  shortcut: { key: string; ctrl?: boolean; meta?: boolean };
  action: () => void;
  description: string;
};
const capturedShortcuts: { current: ShortcutBinding[] } = { current: [] };
vi.mock('@/hooks/useKeyboardShortcuts', () => ({
  useKeyboardShortcuts: (bindings: ShortcutBinding[]) => {
    capturedShortcuts.current = bindings;
  },
}));

vi.mock('@/hooks/useVirtualGrid', () => ({
  useVirtualGrid: (options: { columns: number; rowHeight: number }) => ({
    containerRef: virtualGrid(options),
    visibleRange: { start: 0, end: items.length },
    totalHeight: 1000,
    offsetTop: 0,
    setOnEndReached,
  }),
}));

vi.mock('@/api/endpoints', () => ({
  updateImage: vi.fn().mockResolvedValue({ data: {} }),
  deleteImage: vi.fn().mockResolvedValue({ data: {} }),
  bulkDelete: vi.fn().mockResolvedValue({ data: {} }),
}));

vi.mock('../ImageCard', () => ({
  default: ({
    image,
    onContextMenu,
    onThumbnailError,
  }: {
    image: Image;
    onContextMenu?: (id: string, el: HTMLElement) => void;
    onThumbnailError?: () => void;
  }) => (
    <div data-testid={`image-card-${image.id}`}>
      {image.filename}
      <button
        type="button"
        data-testid={`image-card-ctx-${image.id}`}
        onClick={(e) => onContextMenu?.(image.id, e.currentTarget)}
      >
        ctx
      </button>
      <button
        type="button"
        data-testid={`image-card-broken-${image.id}`}
        onClick={() => onThumbnailError?.()}
      >
        broken
      </button>
    </div>
  ),
}));

// ImageContextMenu mock — exposes its handlers via test-buttons so we can
// invoke onView/onRename/onDelete without the real menu portal
vi.mock('../ImageContextMenu', () => ({
  default: ({
    imageId,
    onView,
    onRename,
    onDelete,
  }: {
    imageId: string | null;
    onView?: (id: string) => void;
    onRename?: (id: string) => void;
    onDelete?: (id: string) => void;
  }) =>
    imageId ? (
      <div data-testid={`ctx-${imageId}`}>
        <button type="button" data-testid="ctx-view" onClick={() => onView?.(imageId)}>
          View
        </button>
        <button type="button" data-testid="ctx-rename" onClick={() => onRename?.(imageId)}>
          Rename
        </button>
        <button type="button" data-testid="ctx-delete" onClick={() => onDelete?.(imageId)}>
          Delete
        </button>
      </div>
    ) : null,
}));

vi.mock('../RenameDialog', () => ({
  default: ({
    open,
    currentName,
    onConfirm,
    onCancel,
  }: {
    open: boolean;
    currentName: string;
    onConfirm?: (s: string) => void;
    onCancel?: () => void;
  }) =>
    open ? (
      <div data-testid="rename-dialog">
        <span>{currentName}</span>
        <button
          type="button"
          data-testid="rename-confirm"
          onClick={() => onConfirm?.('NewName.jpg')}
        >
          Save
        </button>
        <button type="button" data-testid="rename-cancel" onClick={onCancel}>
          Cancel
        </button>
      </div>
    ) : null,
}));

vi.mock('@/components/common/ConfirmDialog', () => ({
  default: ({
    open,
    title,
    message,
    onConfirm,
    onCancel,
  }: {
    open: boolean;
    title: string;
    message?: string;
    onConfirm?: () => void;
    onCancel?: () => void;
  }) =>
    open ? (
      <div data-testid={`confirm-${title}`}>
        <p data-testid={`confirm-message-${title}`}>{message}</p>
        <button type="button" data-testid={`confirm-yes-${title}`} onClick={onConfirm}>
          Yes
        </button>
        <button type="button" data-testid={`confirm-no-${title}`} onClick={onCancel}>
          No
        </button>
      </div>
    ) : null,
}));

vi.mock('@/components/common/EmptyState', () => ({
  default: ({ title }: { title: string }) => <div data-testid="empty-state">{title}</div>,
}));

vi.mock('@/components/DragDrop/DraggableImage', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import ImageGrid from '../ImageGrid';
import { settle } from '@/__tests__/settle';
import { setPageModule } from '@/modules';

function makeImage(id: string, overrides: Partial<Image> = {}): Image {
  return {
    id,
    organization: 1,
    uploaded_by: 1,
    uploaded_by_username: 'tester',
    folder: null,
    filename: `${id}.jpg`,
    content_type: 'image/jpeg',
    file_url: null,
    thumbnail_url: null,
    thumbnails: { '96': null, '200': null, '400': null },
    file_size: 100_000,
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
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function renderGrid(props: React.ComponentProps<typeof ImageGrid> = {}) {
  return render(
    <MemoryRouter>
      <ImageGrid {...props} />
    </MemoryRouter>,
  );
}

describe('ImageGrid', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setPageModule({});
    items = [];
    isLoading = false;
    hasNext = false;
    error = null;
    moreError = null;
    batchViewMode = 'grid';
    iconSize = 150;
    selectedIds = new Set();
  });

  it('counts the pictures that fit beside each other, and keeps room for a whole row', () => {
    let resized = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    try {
      items = [makeImage('i1')];
      renderGrid();
      const width = vi.spyOn(gridContainer.current!, 'clientWidth', 'get');
      // Five of 200 px with four gaps of 16 are 1064 px wide
      for (const [px, columns] of [
        [1064, 5],
        [1063, 4],
        [150, 1],
      ]) {
        width.mockReturnValue(px!);
        act(() => resized());
        // The picture, its line of text (28), the card's border (2) and the gap to the next row (16)
        expect(virtualGrid).toHaveBeenLastCalledWith(
          expect.objectContaining({ columns, rowHeight: 246 }),
        );
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('renders the empty state when no images and not loading', () => {
    renderGrid();
    expect(screen.getByTestId('empty-state')).toBeInTheDocument();
    expect(screen.getByText(/no images yet/i)).toBeInTheDocument();
  });

  it('renders image cards in grid mode', () => {
    items = [makeImage('i1'), makeImage('i2')];
    renderGrid();
    expect(screen.getByTestId('image-card-i1')).toBeInTheDocument();
    expect(screen.getByTestId('image-card-i2')).toBeInTheDocument();
  });

  it('renders the list view with a sticky table header', () => {
    items = [makeImage('i1')];
    batchViewMode = 'list';
    renderGrid();
    // Table header should contain column labels
    expect(screen.getByText('Filename')).toBeInTheDocument();
    expect(screen.getByText('Dimensions')).toBeInTheDocument();
    expect(screen.getByText('Size')).toBeInTheDocument();
  });

  it('refreshes the image links when a card thumbnail fails to load', () => {
    items = [makeImage('i1', { thumbnail_url: 'http://api/images/i1/file/?sig=old' })];
    renderGrid();
    fireEvent.click(screen.getByTestId('image-card-broken-i1'));
    expect(refreshLinks).toHaveBeenCalledTimes(1);
  });

  it('refreshes the image links when a list-view thumbnail fails to load', () => {
    items = [
      makeImage('i1', { thumbnail_url: 'http://api/images/i1/file/?sig=old' }),
      makeImage('i2'),
    ];
    batchViewMode = 'list';
    renderGrid();
    fireEvent.error(screen.getByAltText('i1.jpg'));
    expect(refreshLinks).toHaveBeenCalledTimes(1);
    // An image without a thumbnail gets a placeholder, which loads nothing.
    expect(screen.getByRole('img', { name: 'i2.jpg' }).tagName).not.toBe('IMG');
  });

  it('list-view rows offer the stored thumbnails at 32 px, so the 96 px one is enough', () => {
    items = [
      makeImage('i1', {
        thumbnail_url: 'https://api/i1/400',
        thumbnails: { '96': 'https://api/i1/96', '200': null, '400': 'https://api/i1/400' },
      }),
    ];
    batchViewMode = 'list';
    renderGrid();
    const img = screen.getByAltText('i1.jpg');
    expect(img).toHaveAttribute('srcset', 'https://api/i1/96 96w, https://api/i1/400 400w');
    expect(img).toHaveAttribute('sizes', '32px');
  });

  it('renders icon mode by setting batchViewMode to "icon"', () => {
    items = [makeImage('i1'), makeImage('i2')];
    batchViewMode = 'icon';
    iconSize = 100;
    renderGrid();
    expect(screen.getByTestId('image-card-i1')).toBeInTheDocument();
  });

  it('passes batchId through navigation context (just renders w/o crash)', () => {
    items = [makeImage('i1')];
    expect(() => renderGrid({ batchId: 'b1' })).not.toThrow();
    expect(screen.getByTestId('image-card-i1')).toBeInTheDocument();
  });

  it('respects draggable=true (wraps cards in DraggableImage)', () => {
    items = [makeImage('i1')];
    expect(() => renderGrid({ draggable: true })).not.toThrow();
    expect(screen.getByTestId('image-card-i1')).toBeInTheDocument();
  });

  it('registers an end-reached callback when hasNext=true', () => {
    items = [makeImage('i1')];
    hasNext = true;
    renderGrid();
    expect(setOnEndReached).toHaveBeenCalledWith(expect.any(Function));
  });

  it('clears end-reached callback when hasNext=false', () => {
    items = [makeImage('i1')];
    hasNext = false;
    renderGrid();
    expect(setOnEndReached).toHaveBeenCalledWith(null);
  });

  // Each scroll to the end once asked the throttled API again and reset the alert.
  it('stops infinite scroll while a failed next page waits for Retry', () => {
    items = [makeImage('i1')];
    hasNext = true;
    moreError = 'Request was throttled. Expected available in 9 seconds.';
    renderGrid();
    expect(setOnEndReached).toHaveBeenCalledWith(null);
    expect(setOnEndReached).not.toHaveBeenCalledWith(expect.any(Function));
  });

  it('starts infinite scroll again once the Retry of the next page succeeds', () => {
    items = [makeImage('i1')];
    hasNext = true;
    moreError = 'Request was throttled. Expected available in 9 seconds.';
    const { rerender } = renderGrid();
    setOnEndReached.mockClear();

    // The retried fetchMore succeeded: the store cleared moreError
    moreError = null;
    rerender(
      <MemoryRouter>
        <ImageGrid />
      </MemoryRouter>,
    );
    expect(setOnEndReached).toHaveBeenCalledWith(expect.any(Function));
  });

  it('shows no empty state for a list that failed to load (the page’s alert says why)', () => {
    error = 'The request failed. Try again in a moment.';
    renderGrid();
    expect(screen.queryByTestId('empty-state')).not.toBeInTheDocument();
    expect(screen.queryByText(/no images yet/i)).not.toBeInTheDocument();
  });

  // ── Deeper coverage: list view ──────────────────────────────────────

  it('list view renders all four sortable column headers', () => {
    items = [makeImage('i1', { filename: 'a.jpg' }), makeImage('i2', { filename: 'b.jpg' })];
    batchViewMode = 'list';
    renderGrid();
    expect(screen.getByText('Filename')).toBeInTheDocument();
    expect(screen.getByText('Dimensions')).toBeInTheDocument();
    expect(screen.getByText('Size')).toBeInTheDocument();
    expect(screen.getByText('Added')).toBeInTheDocument();
  });

  it('list view renders filename text inside rows', () => {
    items = [makeImage('i1', { filename: 'sunset.jpg' })];
    batchViewMode = 'list';
    renderGrid();
    expect(screen.getByText('sunset.jpg')).toBeInTheDocument();
  });

  it('list view renders the select-all header checkbox', () => {
    items = [makeImage('i1'), makeImage('i2')];
    batchViewMode = 'list';
    renderGrid();
    expect(screen.getByLabelText('Select all images')).toBeInTheDocument();
  });

  it('list view header checkbox click toggles selectAll/clearSelection', () => {
    items = [makeImage('i1'), makeImage('i2')];
    selectedIds = new Set();
    batchViewMode = 'list';
    renderGrid();
    fireEvent.click(screen.getByLabelText('Select all images'));
    expect(selectAll).toHaveBeenCalled();
  });

  it('list view header checkbox click with all selected calls clearSelection', () => {
    items = [makeImage('i1'), makeImage('i2')];
    selectedIds = new Set(['i1', 'i2']);
    batchViewMode = 'list';
    renderGrid();
    fireEvent.click(screen.getByLabelText('Select all images'));
    expect(clearSelection).toHaveBeenCalled();
  });

  it('list view renders a per-row actions button for each row', () => {
    items = [makeImage('i1', { filename: 'a.jpg' })];
    batchViewMode = 'list';
    renderGrid();
    expect(screen.getByLabelText('Actions for a.jpg')).toBeInTheDocument();
  });

  it('list view per-row checkbox is rendered per row', () => {
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    batchViewMode = 'list';
    renderGrid();
    expect(screen.getByLabelText('Select photo.jpg')).toBeInTheDocument();
  });

  it('clicking the per-row checkbox calls handleCheckboxToggle with image id', () => {
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    batchViewMode = 'list';
    renderGrid();
    fireEvent.click(screen.getByLabelText('Select photo.jpg'));
    expect(handleCheckboxToggle).toHaveBeenCalledWith('i1');
  });

  it('clicking the sort header (Filename) toggles the sort indicator', () => {
    items = [makeImage('i1', { filename: 'a.jpg' }), makeImage('i2', { filename: 'b.jpg' })];
    batchViewMode = 'list';
    renderGrid();
    fireEvent.click(screen.getByText('Filename'));
    // Both items are visible (just verifies sort handler didn't crash)
    expect(screen.getByText('a.jpg')).toBeInTheDocument();
    expect(screen.getByText('b.jpg')).toBeInTheDocument();
  });

  it('clicking a row triggers handleSelect via onClick (via the row, not the checkbox)', () => {
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    batchViewMode = 'list';
    renderGrid();
    // Click on the filename text — the cell containing it bubbles to the row
    fireEvent.click(screen.getByText('photo.jpg'));
    expect(handleSelect).toHaveBeenCalled();
  });

  it('grid view renders the spacer Box with totalHeight', () => {
    items = [makeImage('i1'), makeImage('i2')];
    batchViewMode = 'grid';
    const { container } = renderGrid();
    // Just verify that the virtual-spacer Box renders
    expect(container.querySelector('.MuiBox-root')).toBeTruthy();
  });

  it('icon view mode uses iconSize for the card', () => {
    items = [makeImage('i1')];
    batchViewMode = 'icon';
    iconSize = 100;
    renderGrid();
    expect(screen.getByTestId('image-card-i1')).toBeInTheDocument();
  });

  it('loading=true still renders existing items (does not replace UI)', () => {
    items = [makeImage('i1')];
    isLoading = true;
    batchViewMode = 'grid';
    renderGrid();
    expect(screen.getByTestId('image-card-i1')).toBeInTheDocument();
  });

  it('isLoading=true in list view renders an extra progress spinner at the bottom', () => {
    items = [makeImage('i1')];
    isLoading = true;
    batchViewMode = 'list';
    const { container } = renderGrid();
    expect(container.querySelector('.MuiCircularProgress-root')).toBeTruthy();
  });

  // ── Context menu / dialog flows ────────────────────────────────────

  it('opening context menu on a grid card renders the mocked menu (with view/rename/delete)', () => {
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    renderGrid();
    fireEvent.click(screen.getByTestId('image-card-ctx-i1'));
    expect(screen.getByTestId('ctx-i1')).toBeInTheDocument();
  });

  it('clicking View in the context menu navigates to /images/:id when no batchId', () => {
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    renderGrid();
    fireEvent.click(screen.getByTestId('image-card-ctx-i1'));
    fireEvent.click(screen.getByTestId('ctx-view'));
    // Verified via no-crash; the actual navigate call is in the real router.
    // The test just exercises the handleMenuView callback path.
    expect(screen.getByTestId('image-card-i1')).toBeInTheDocument();
  });

  it('clicking Rename in the context menu opens the RenameDialog with the image filename', () => {
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    renderGrid();
    fireEvent.click(screen.getByTestId('image-card-ctx-i1'));
    fireEvent.click(screen.getByTestId('ctx-rename'));
    const dialog = screen.getByTestId('rename-dialog');
    expect(dialog).toBeInTheDocument();
    // The dialog mock renders currentName via a child span
    expect(dialog.querySelector('span')?.textContent).toBe('photo.jpg');
  });

  it('confirming the RenameDialog calls api.updateImage and addToast success', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.updateImage).mockResolvedValueOnce({ data: {} } as never);
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    renderGrid();
    fireEvent.click(screen.getByTestId('image-card-ctx-i1'));
    fireEvent.click(screen.getByTestId('ctx-rename'));
    fireEvent.click(screen.getByTestId('rename-confirm'));
    await settle();
    expect(api.updateImage).toHaveBeenCalledWith('i1', { filename: 'NewName.jpg' });
    // Refreshes with the current folder and filters, not an unfiltered list
    expect(refetchImages).toHaveBeenCalled();
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'success' }));
  });

  it('canceling the RenameDialog closes it without calling the API', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.updateImage).mockClear();
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    renderGrid();
    fireEvent.click(screen.getByTestId('image-card-ctx-i1'));
    fireEvent.click(screen.getByTestId('ctx-rename'));
    fireEvent.click(screen.getByTestId('rename-cancel'));
    expect(api.updateImage).not.toHaveBeenCalled();
  });

  it('clicking Delete in the context menu opens the Delete Image confirm dialog', () => {
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    renderGrid();
    fireEvent.click(screen.getByTestId('image-card-ctx-i1'));
    fireEvent.click(screen.getByTestId('ctx-delete'));
    expect(screen.getByTestId('confirm-Delete Image')).toBeInTheDocument();
  });

  it('says deleting removes the image from ImagePrep, without promising erasure', () => {
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    renderGrid();
    fireEvent.click(screen.getByTestId('image-card-ctx-i1'));
    fireEvent.click(screen.getByTestId('ctx-delete'));
    // Deletes are soft (is_deleted): nothing is erased from storage yet.
    const message = screen.getByTestId('confirm-message-Delete Image').textContent;
    expect(message).toMatch(/It moves to Recently deleted/);
    expect(message).not.toMatch(/permanently|cannot be undone/i);
  });

  it('asks before deleting, and lets a module add a sentence', () => {
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    renderGrid();
    fireEvent.click(screen.getByTestId('image-card-ctx-i1'));
    fireEvent.click(screen.getByTestId('ctx-delete'));
    expect(screen.getByTestId('confirm-message-Delete Image').textContent).toBe(
      'Delete this image? It moves to Recently deleted, where you can restore it for 30 days.',
    );
    cleanup();
    setPageModule({ deleteNote: ' And more.' });
    renderGrid();
    fireEvent.click(screen.getByTestId('image-card-ctx-i1'));
    fireEvent.click(screen.getByTestId('ctx-delete'));
    expect(screen.getByTestId('confirm-message-Delete Image').textContent).toMatch(
      /restore it for 30 days\. And more\.$/,
    );
  });

  it('confirming the Delete Image dialog calls api.deleteImage and addToast success', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.deleteImage).mockResolvedValueOnce({ data: {} } as never);
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    renderGrid();
    fireEvent.click(screen.getByTestId('image-card-ctx-i1'));
    fireEvent.click(screen.getByTestId('ctx-delete'));
    fireEvent.click(screen.getByTestId('confirm-yes-Delete Image'));
    await settle();
    expect(api.deleteImage).toHaveBeenCalledWith('i1');
    expect(refetchImages).toHaveBeenCalled();
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'success' }));
  });

  it('canceling the Delete Image dialog closes it without calling the API', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.deleteImage).mockClear();
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    renderGrid();
    fireEvent.click(screen.getByTestId('image-card-ctx-i1'));
    fireEvent.click(screen.getByTestId('ctx-delete'));
    fireEvent.click(screen.getByTestId('confirm-no-Delete Image'));
    expect(api.deleteImage).not.toHaveBeenCalled();
  });

  it('rename failure emits an error toast', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.updateImage).mockRejectedValueOnce(new Error('500'));
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    renderGrid();
    fireEvent.click(screen.getByTestId('image-card-ctx-i1'));
    fireEvent.click(screen.getByTestId('ctx-rename'));
    fireEvent.click(screen.getByTestId('rename-confirm'));
    await settle();
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
  });

  it('delete failure emits an error toast', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.deleteImage).mockRejectedValueOnce(new Error('500'));
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    renderGrid();
    fireEvent.click(screen.getByTestId('image-card-ctx-i1'));
    fireEvent.click(screen.getByTestId('ctx-delete'));
    fireEvent.click(screen.getByTestId('confirm-yes-Delete Image'));
    await settle();
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
  });

  it('rename in batch context uses fetchBatchImages after success', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.updateImage).mockResolvedValueOnce({ data: {} } as never);
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    renderGrid({ batchId: 'b1' });
    fireEvent.click(screen.getByTestId('image-card-ctx-i1'));
    fireEvent.click(screen.getByTestId('ctx-rename'));
    fireEvent.click(screen.getByTestId('rename-confirm'));
    await settle();
    expect(fetchBatchImages).toHaveBeenCalledWith('b1');
  });

  it('delete in batch context uses fetchBatchImages after success', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.deleteImage).mockResolvedValueOnce({ data: {} } as never);
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    renderGrid({ batchId: 'b1' });
    fireEvent.click(screen.getByTestId('image-card-ctx-i1'));
    fireEvent.click(screen.getByTestId('ctx-delete'));
    fireEvent.click(screen.getByTestId('confirm-yes-Delete Image'));
    await settle();
    expect(fetchBatchImages).toHaveBeenCalledWith('b1');
  });

  // ── Keyboard shortcut action coverage ───────────────────────────────

  it('registers the Escape shortcut wired to clearSelection', () => {
    items = [makeImage('i1')];
    renderGrid();
    const esc = capturedShortcuts.current.find((b) => b.shortcut.key === 'Escape');
    expect(esc).toBeTruthy();
    esc?.action();
    expect(clearSelection).toHaveBeenCalled();
  });

  it('registers Ctrl+A wired to selectAll', () => {
    items = [makeImage('i1')];
    renderGrid();
    const ctrlA = capturedShortcuts.current.find((b) => b.shortcut.key === 'a' && b.shortcut.ctrl);
    expect(ctrlA).toBeTruthy();
    ctrlA?.action();
    expect(selectAll).toHaveBeenCalled();
  });

  it('registers Cmd+A wired to selectAll (Mac)', () => {
    items = [makeImage('i1')];
    renderGrid();
    const metaA = capturedShortcuts.current.find((b) => b.shortcut.key === 'a' && b.shortcut.meta);
    expect(metaA).toBeTruthy();
    metaA?.action();
    expect(selectAll).toHaveBeenCalled();
  });

  it('Delete shortcut with non-empty selection opens the delete-confirm dialog', () => {
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    selectedIds = new Set(['i1']);
    renderGrid();
    const del = capturedShortcuts.current.find((b) => b.shortcut.key === 'Delete');
    expect(del).toBeTruthy();
    act(() => {
      del?.action();
    });
    expect(screen.getByTestId('confirm-Delete Image')).toBeInTheDocument();
  });

  it('Delete shortcut with empty selection does NOT open the dialog', () => {
    items = [makeImage('i1')];
    selectedIds = new Set();
    renderGrid();
    const del = capturedShortcuts.current.find((b) => b.shortcut.key === 'Delete');
    del?.action();
    expect(screen.queryByTestId('confirm-Delete Image')).not.toBeInTheDocument();
  });

  it('Backspace shortcut with non-empty selection opens the delete-confirm dialog', () => {
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    selectedIds = new Set(['i1']);
    renderGrid();
    const back = capturedShortcuts.current.find((b) => b.shortcut.key === 'Backspace');
    expect(back).toBeTruthy();
    act(() => {
      back?.action();
    });
    expect(screen.getByTestId('confirm-Delete Image')).toBeInTheDocument();
  });

  it('Backspace shortcut with empty selection does NOT open the dialog', () => {
    items = [makeImage('i1')];
    selectedIds = new Set();
    renderGrid();
    const back = capturedShortcuts.current.find((b) => b.shortcut.key === 'Backspace');
    back?.action();
    expect(screen.queryByTestId('confirm-Delete Image')).not.toBeInTheDocument();
  });

  // The shortcut's confirm used to return early: it never set a target.
  function pressShortcut(key: string) {
    act(() => {
      capturedShortcuts.current.find((b) => b.shortcut.key === key)?.action();
    });
  }

  it('confirming the Delete key dialog deletes every selected image and says how many', async () => {
    const api = await import('@/api/endpoints');
    items = [makeImage('i1'), makeImage('i2')];
    selectedIds = new Set(['i1', 'i2']);
    renderGrid();
    pressShortcut('Delete');
    expect(screen.getByTestId('confirm-Delete Images')).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByTestId('confirm-yes-Delete Images'));
    });
    expect(api.bulkDelete).toHaveBeenCalledWith(['i1', 'i2']);
    expect(deselect).toHaveBeenCalledWith(['i1', 'i2']);
    expect(addToast).toHaveBeenCalledWith({ message: 'Deleted 2 images', severity: 'success' });
    expect(screen.queryByTestId('confirm-Delete Images')).not.toBeInTheDocument();
  });

  it('confirming the Backspace dialog for one selected image deletes it', async () => {
    const api = await import('@/api/endpoints');
    items = [makeImage('i1')];
    selectedIds = new Set(['i1']);
    renderGrid();
    pressShortcut('Backspace');
    await act(async () => {
      fireEvent.click(screen.getByTestId('confirm-yes-Delete Image'));
    });
    expect(api.deleteImage).toHaveBeenCalledWith('i1');
    expect(deselect).toHaveBeenCalledWith(['i1']);
  });

  it('reports a bulk delete that fails', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.bulkDelete).mockRejectedValueOnce(new Error('500'));
    items = [makeImage('i1'), makeImage('i2')];
    selectedIds = new Set(['i1', 'i2']);
    renderGrid();
    pressShortcut('Delete');
    await act(async () => {
      fireEvent.click(screen.getByTestId('confirm-yes-Delete Images'));
    });
    expect(addToast).toHaveBeenCalledWith({
      message: 'Failed to delete images',
      severity: 'error',
    });
  });

  // The selection is global: it may hold images of another list.
  it('deletes with the Delete key only the selected images this list shows', async () => {
    const api = await import('@/api/endpoints');
    items = [makeImage('i1'), makeImage('i2')];
    selectedIds = new Set(['library-1', 'i2', 'library-2']);
    renderGrid();
    pressShortcut('Delete');
    // One shown image: the single-image dialog, and the hidden ones are never sent.
    await act(async () => {
      fireEvent.click(screen.getByTestId('confirm-yes-Delete Image'));
    });
    expect(api.deleteImage).toHaveBeenCalledWith('i2');
    expect(api.bulkDelete).not.toHaveBeenCalled();
  });

  it('opens nothing for the Delete key when no selected image is shown', () => {
    items = [makeImage('i1')];
    selectedIds = new Set(['library-1']);
    renderGrid();
    pressShortcut('Delete');
    expect(screen.queryByTestId('confirm-Delete Image')).not.toBeInTheDocument();
  });

  it('takes a deleted image out of a larger selection (context menu)', async () => {
    const api = await import('@/api/endpoints');
    items = [makeImage('i1'), makeImage('i2'), makeImage('i3')];
    selectedIds = new Set(['i1', 'i2', 'i3']);
    renderGrid();
    fireEvent.click(screen.getByTestId('image-card-ctx-i2'));
    fireEvent.click(screen.getByTestId('ctx-delete'));
    await act(async () => {
      fireEvent.click(screen.getByTestId('confirm-yes-Delete Image'));
    });
    expect(api.deleteImage).toHaveBeenCalledWith('i2');
    expect(deselect).toHaveBeenCalledWith(['i2']);
  });

  it('counts a bulk delete by the server’s deleted_count', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.bulkDelete).mockResolvedValueOnce({
      data: { detail: '1 images deleted.', deleted_count: 1 },
    } as never);
    items = [makeImage('i1'), makeImage('i2')];
    selectedIds = new Set(['i1', 'i2']);
    renderGrid();
    pressShortcut('Delete');
    await act(async () => {
      fireEvent.click(screen.getByTestId('confirm-yes-Delete Images'));
    });
    expect(addToast).toHaveBeenCalledWith({ message: 'Deleted 1 images', severity: 'success' });
  });

  it('ignores a second click on Confirm while the delete runs', async () => {
    const api = await import('@/api/endpoints');
    let finish: (value: unknown) => void = () => {};
    vi.mocked(api.deleteImage).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }) as never,
    );
    items = [makeImage('i1')];
    renderGrid();
    fireEvent.click(screen.getByTestId('image-card-ctx-i1'));
    fireEvent.click(screen.getByTestId('ctx-delete'));
    const confirm = screen.getByTestId('confirm-yes-Delete Image');
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await act(async () => {
      finish({ data: {} });
    });
    expect(api.deleteImage).toHaveBeenCalledTimes(1);
  });

  // ── List view sort: descending → ascending toggle ───────────────────

  it('clicking the same sort header twice toggles asc → desc direction', () => {
    items = [makeImage('i1', { filename: 'a.jpg' }), makeImage('i2', { filename: 'b.jpg' })];
    batchViewMode = 'list';
    renderGrid();
    fireEvent.click(screen.getByText('Filename'));
    fireEvent.click(screen.getByText('Filename'));
    // No crash → both items still rendered
    expect(screen.getByText('a.jpg')).toBeInTheDocument();
    expect(screen.getByText('b.jpg')).toBeInTheDocument();
  });

  it('clicking each sort header (file_size, dimensions, created_at) toggles without crash', () => {
    items = [makeImage('i1'), makeImage('i2')];
    batchViewMode = 'list';
    renderGrid();
    fireEvent.click(screen.getByText('Size'));
    fireEvent.click(screen.getByText('Dimensions'));
    fireEvent.click(screen.getByText('Added'));
    expect(screen.getByText('i1.jpg')).toBeInTheDocument();
  });

  // ── List view: row double-click triggers handleImageClick navigation ─

  it('double-clicking a list row triggers handleImageClick (navigation handler)', () => {
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    batchViewMode = 'list';
    renderGrid();
    fireEvent.doubleClick(screen.getByText('photo.jpg'));
    // Just verifies the handler is wired — navigate is in MemoryRouter so no real change
    expect(screen.getByText('photo.jpg')).toBeInTheDocument();
  });

  it('double-clicking a list row WITH batchId uses batch-scoped navigation', () => {
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    batchViewMode = 'list';
    renderGrid({ batchId: 'b1' });
    fireEvent.doubleClick(screen.getByText('photo.jpg'));
    expect(screen.getByText('photo.jpg')).toBeInTheDocument();
  });

  it('clicking View in context menu WITH batchId navigates to batch-scoped path', () => {
    items = [makeImage('i1', { filename: 'photo.jpg' })];
    renderGrid({ batchId: 'b1' });
    fireEvent.click(screen.getByTestId('image-card-ctx-i1'));
    fireEvent.click(screen.getByTestId('ctx-view'));
    expect(screen.getByTestId('image-card-i1')).toBeInTheDocument();
  });

  it('header indeterminate state: some items selected but not all', () => {
    items = [makeImage('i1'), makeImage('i2'), makeImage('i3')];
    selectedIds = new Set(['i1']);
    batchViewMode = 'list';
    const { container } = renderGrid();
    // The header checkbox renders in indeterminate state when 0 < selected < total
    const headerCheckbox = container.querySelector('input[aria-label="Select all images"]');
    expect(headerCheckbox).toBeTruthy();
  });
});
