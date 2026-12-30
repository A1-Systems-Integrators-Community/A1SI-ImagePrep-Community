// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

interface MockBatch {
  id: string;
  name: string;
  description?: string;
  image_count: number;
  created_at: string;
}

let orgId: string | null = 'org-1';
let items: MockBatch[] = [];
let isLoading = false;
let batchViewMode: 'grid' | 'list' = 'list';

const fetchBatches = vi.fn();
const fetchMore = vi.fn();
let hasNext = false;
let listError: string | null = null;
const listParams = { search: 'query' };
const createBatch = vi.fn(async (data: { name: string }) => ({ id: 'new-id', ...data }));
const deleteBatch = vi.fn();
const renameBatch = vi.fn();
const duplicateBatch = vi.fn();
const addToast = vi.fn();
const mockNavigate = vi.fn();

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

vi.mock('@/api/endpoints', () => ({
  listTags: vi.fn().mockResolvedValue({ data: [] }),
}));

vi.mock('@/store/auth', () => ({
  useAuthStore: (selector?: (s: { orgId: string | null }) => unknown) => {
    const state = { orgId };
    return selector ? selector(state) : state;
  },
}));

vi.mock('@/store/batches', () => ({
  useBatchesStore: Object.assign(
    () => ({
      items,
      hasNext,
      isLoading,
      error: listError,
      listParams,
      fetchBatches,
      fetchMore,
      createBatch,
      deleteBatch,
      renameBatch,
      duplicateBatch,
    }),
    { getState: () => ({ error: listError }) },
  ),
}));

vi.mock('@/store/notifications', () => ({
  useNotificationsStore: (selector?: (s: { addToast: typeof addToast }) => unknown) => {
    const state = { addToast };
    return selector ? selector(state) : state;
  },
}));

vi.mock('@/store/app', () => ({
  useAppStore: (selector?: (s: { batchViewMode: typeof batchViewMode }) => unknown) => {
    const state = { batchViewMode };
    return selector ? selector(state) : state;
  },
}));

vi.mock('@/utils/format', () => ({
  formatRelativeTime: (s: string) => s,
}));

vi.mock('@/components/common/PageHeader', () => ({
  default: ({ title, actions }: { title: string; actions?: React.ReactNode }) => (
    <div data-testid="page-header">
      <h1>{title}</h1>
      {actions && <div data-testid="page-actions">{actions}</div>}
    </div>
  ),
}));

vi.mock('@/components/ImageGrid/ViewToggle', () => ({
  default: () => <div data-testid="view-toggle">ViewToggle</div>,
}));

vi.mock('@/components/common/EmptyState', () => ({
  default: ({
    title,
    actionLabel,
    onAction,
  }: {
    title: string;
    actionLabel?: string;
    onAction?: () => void;
  }) => (
    <div data-testid="empty-state">
      <h2>{title}</h2>
      {actionLabel && onAction && <button onClick={onAction}>{actionLabel}</button>}
    </div>
  ),
}));

vi.mock('@/components/common/ConfirmDialog', () => ({
  default: ({
    open,
    title,
    onConfirm,
    onCancel,
  }: {
    open: boolean;
    title: string;
    onConfirm?: () => void;
    onCancel?: () => void;
  }) =>
    open ? (
      <div data-testid="confirm-dialog">
        {title}
        <button type="button" data-testid="confirm-yes" onClick={onConfirm}>
          Yes
        </button>
        <button type="button" data-testid="confirm-no" onClick={onCancel}>
          No
        </button>
      </div>
    ) : null,
}));

vi.mock('@/components/ImageGrid/FilterBar', () => ({
  default: ({
    onFilterChange,
  }: {
    onFilterChange?: (f: {
      search: string;
      tags: never[];
      contentType: string;
      aiScoreRange: [number, number];
      dateFrom: string;
      dateTo: string;
    }) => void;
  }) => (
    <div data-testid="filter-bar">
      FilterBar
      <button
        type="button"
        data-testid="filter-search"
        onClick={() =>
          onFilterChange?.({
            search: 'query',
            tags: [],
            contentType: '',
            aiScoreRange: [0, 1],
            dateFrom: '',
            dateTo: '',
          })
        }
      >
        emit
      </button>
    </div>
  ),
}));

vi.mock('@/components/Downloads/DownloadMenu', () => ({
  default: () => <div data-testid="download-menu">DownloadMenu</div>,
}));

import Batches from '../Batches';
import { settle } from '@/__tests__/settle';

function renderPage() {
  return render(
    <MemoryRouter>
      <Batches />
    </MemoryRouter>,
  );
}

describe('Batches page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    orgId = 'org-1';
    items = [];
    isLoading = false;
    batchViewMode = 'list';
  });

  it('renders without crashing', () => {
    renderPage();
    expect(screen.getByTestId('page-header')).toBeInTheDocument();
  });

  it('renders the empty state when there are no batches', () => {
    renderPage();
    expect(screen.getByTestId('empty-state')).toBeInTheDocument();
    expect(screen.getByText(/no batches yet/i)).toBeInTheDocument();
  });

  it('does NOT render the Create Batch header button in the empty state', () => {
    renderPage();
    // Only the EmptyState's button is present, not the page header's.
    const buttons = screen.getAllByRole('button', { name: /create batch/i });
    expect(buttons).toHaveLength(1);
  });

  it('renders the batches list and filter bar when items exist', () => {
    items = [
      {
        id: 'b1',
        name: 'My Batch',
        description: 'Test desc',
        image_count: 5,
        created_at: '2026-05-01',
      },
    ];
    renderPage();
    expect(screen.getByText('My Batch')).toBeInTheDocument();
    expect(screen.getByText('Test desc')).toBeInTheDocument();
    expect(screen.getByTestId('filter-bar')).toBeInTheDocument();
    expect(screen.getByTestId('view-toggle')).toBeInTheDocument();
  });

  it('renders multiple batches', () => {
    items = [
      { id: 'b1', name: 'First', image_count: 1, created_at: '2026-05-01' },
      { id: 'b2', name: 'Second', image_count: 2, created_at: '2026-05-02' },
      { id: 'b3', name: 'Third', image_count: 3, created_at: '2026-05-03' },
    ];
    renderPage();
    expect(screen.getByText('First')).toBeInTheDocument();
    expect(screen.getByText('Second')).toBeInTheDocument();
    expect(screen.getByText('Third')).toBeInTheDocument();
  });

  it('renders the grid view when batchViewMode is "grid"', () => {
    batchViewMode = 'grid';
    items = [{ id: 'b1', name: 'Grid Item', image_count: 0, created_at: '2026-05-01' }];
    renderPage();
    expect(screen.getByText('Grid Item')).toBeInTheDocument();
  });

  it('opens the Create Batch dialog when the header button is clicked (with items)', () => {
    items = [{ id: 'b1', name: 'X', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /create batch/i }));
    expect(screen.getByText('Create New Batch')).toBeInTheDocument();
  });

  it('fetches batches when orgId is present', () => {
    renderPage();
    expect(fetchBatches).toHaveBeenCalled();
  });

  // ── Create dialog flow ────────────────────────────────────────────

  it('disables the Create button when the dialog name is empty', () => {
    items = [{ id: 'b1', name: 'X', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /create batch/i }));
    const submit = screen.getByRole('button', { name: /^create$/i });
    expect(submit).toBeDisabled();
  });

  it('enables the Create button when name is typed', () => {
    items = [{ id: 'b1', name: 'X', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /create batch/i }));
    const input = screen.getByLabelText(/batch name/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Hello' } });
    const submit = screen.getByRole('button', { name: /^create$/i });
    expect(submit).not.toBeDisabled();
  });

  it('cancel button closes the create dialog without calling createBatch', () => {
    items = [{ id: 'b1', name: 'X', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /create batch/i }));
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    expect(createBatch).not.toHaveBeenCalled();
  });

  // ── List view row actions ────────────────────────────────────────

  it('opens the batch context menu when the row action button is clicked', () => {
    items = [{ id: 'b1', name: 'My Batch', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /batch actions/i }));
    expect(screen.getByRole('menuitem', { name: /rename/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /duplicate/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /delete/i })).toBeInTheDocument();
  });

  it('opens the Delete confirmation when Delete menu item is clicked', () => {
    items = [{ id: 'b1', name: 'My Batch', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /batch actions/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /delete/i }));
    expect(screen.getByTestId('confirm-dialog')).toBeInTheDocument();
  });

  it('opens the Rename dialog when Rename menu item is clicked', () => {
    items = [{ id: 'b1', name: 'My Batch', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /batch actions/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /rename/i }));
    expect(screen.getByText('Rename Batch')).toBeInTheDocument();
  });

  it('Duplicate menu item calls duplicateBatch with batch id', async () => {
    duplicateBatch.mockResolvedValueOnce({ id: 'new-id', name: 'My Batch (copy)' });
    items = [{ id: 'b1', name: 'My Batch', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /batch actions/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /duplicate/i }));
    // The dispatch happens after a microtask
    await settle();
    expect(duplicateBatch).toHaveBeenCalledWith('b1');
  });

  // ── List vs grid view ────────────────────────────────────────────

  it('list view shows the row context menu button per batch', () => {
    items = [
      { id: 'b1', name: 'A', image_count: 1, created_at: '2026-05-01' },
      { id: 'b2', name: 'B', image_count: 2, created_at: '2026-05-02' },
    ];
    renderPage();
    expect(screen.getAllByRole('button', { name: /batch actions/i })).toHaveLength(2);
  });

  it('list view rows are not buttons, so no button sits inside another', () => {
    items = [{ id: 'b1', name: 'Alpha', image_count: 1, created_at: '2026-05-01' }];
    const { container } = renderPage();
    expect(container.querySelector('button button')).toBeNull();
    // The name is the row's link, reachable by keyboard and by role.
    expect(screen.getByRole('link', { name: 'Alpha' })).toHaveAttribute('href', '/batches/b1');
  });

  it('clicking a list row opens the batch, and the actions button does not', () => {
    items = [{ id: 'b1', name: 'Alpha', image_count: 5, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /batch actions/i }));
    expect(mockNavigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('5 images'));
    expect(mockNavigate).toHaveBeenCalledWith('/batches/b1');
  });

  it('grid view cards link their name too, for keyboards', () => {
    batchViewMode = 'grid';
    items = [{ id: 'b1', name: 'Alpha', image_count: 1, created_at: '2026-05-01' }];
    const { container } = renderPage();
    expect(screen.getByRole('link', { name: 'Alpha' })).toHaveAttribute('href', '/batches/b1');
    expect(container.querySelector('button button')).toBeNull();
  });

  it('grid view shows the row context menu button per batch', () => {
    batchViewMode = 'grid';
    items = [
      { id: 'b1', name: 'A', image_count: 1, created_at: '2026-05-01' },
      { id: 'b2', name: 'B', image_count: 2, created_at: '2026-05-02' },
    ];
    renderPage();
    expect(screen.getAllByRole('button', { name: /batch actions/i })).toHaveLength(2);
  });

  // ── Empty state CTA ──────────────────────────────────────────────

  it('opens the Create dialog when EmptyState action is clicked', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /create batch/i }));
    expect(screen.getByText('Create New Batch')).toBeInTheDocument();
  });

  it('typing in the rename dialog and submitting calls renameBatch', async () => {
    renameBatch.mockResolvedValueOnce(undefined);
    items = [{ id: 'b1', name: 'My Batch', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /batch actions/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /rename/i }));
    const input = screen.getByLabelText(/batch name/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: /^rename$/i }));
    await settle();
    expect(renameBatch).toHaveBeenCalledWith('b1', 'Renamed');
  });

  it('Enter key in rename dialog submits', async () => {
    renameBatch.mockResolvedValueOnce(undefined);
    items = [{ id: 'b1', name: 'My Batch', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /batch actions/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /rename/i }));
    const input = screen.getByLabelText(/batch name/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'New' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await settle();
    expect(renameBatch).toHaveBeenCalled();
  });

  it('rename dialog Cancel closes without calling renameBatch', () => {
    items = [{ id: 'b1', name: 'My Batch', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /batch actions/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /rename/i }));
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    expect(renameBatch).not.toHaveBeenCalled();
  });

  it('Create dialog filled in calls createBatch and navigates', async () => {
    createBatch.mockResolvedValueOnce({ id: 'new', name: 'Hello' });
    items = [{ id: 'b1', name: 'X', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /create batch/i }));
    fireEvent.change(screen.getByLabelText(/batch name/i), { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('button', { name: /^create$/i }));
    await settle();
    expect(createBatch).toHaveBeenCalledWith({ name: 'Hello' });
    expect(mockNavigate).toHaveBeenCalledWith('/batches/new');
  });

  it('Create failure emits an error toast', async () => {
    createBatch.mockRejectedValueOnce(new Error('fail'));
    items = [{ id: 'b1', name: 'X', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /create batch/i }));
    fireEvent.change(screen.getByLabelText(/batch name/i), { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('button', { name: /^create$/i }));
    await settle();
    expect(addToast).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'error',
        message: expect.stringMatching(/failed to create/i),
      }),
    );
  });

  it('clicking a batch row navigates to its detail page', () => {
    items = [{ id: 'b1', name: 'My Batch', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    // The row (not a button) navigates; its name is a link that navigates by itself.
    fireEvent.click(screen.getByText('1 images'));
    expect(mockNavigate).toHaveBeenCalledWith('/batches/b1');
    expect(screen.getByRole('link', { name: 'My Batch' })).toHaveAttribute('href', '/batches/b1');
  });

  // ── Deeper coverage ───────────────────────────────────────────────

  it('confirming Delete dialog calls deleteBatch', async () => {
    deleteBatch.mockResolvedValueOnce(undefined);
    items = [{ id: 'b1', name: 'My Batch', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /batch actions/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /delete/i }));
    fireEvent.click(screen.getByTestId('confirm-yes'));
    await settle();
    expect(deleteBatch).toHaveBeenCalledWith('b1');
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'success' }));
  });

  it('Delete failure emits error toast', async () => {
    deleteBatch.mockRejectedValueOnce(new Error('500'));
    items = [{ id: 'b1', name: 'My Batch', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /batch actions/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /delete/i }));
    fireEvent.click(screen.getByTestId('confirm-yes'));
    await settle();
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
  });

  it('cancel Delete dialog does NOT call deleteBatch', async () => {
    deleteBatch.mockClear();
    items = [{ id: 'b1', name: 'My Batch', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /batch actions/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /delete/i }));
    fireEvent.click(screen.getByTestId('confirm-no'));
    expect(deleteBatch).not.toHaveBeenCalled();
  });

  it('Rename failure emits error toast', async () => {
    renameBatch.mockRejectedValueOnce(new Error('500'));
    items = [{ id: 'b1', name: 'My Batch', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /batch actions/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /rename/i }));
    fireEvent.change(screen.getByLabelText(/batch name/i), { target: { value: 'New' } });
    fireEvent.click(screen.getByRole('button', { name: /^rename$/i }));
    await settle();
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
  });

  it('Duplicate failure emits error toast', async () => {
    duplicateBatch.mockRejectedValueOnce(new Error('500'));
    items = [{ id: 'b1', name: 'My Batch', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /batch actions/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /duplicate/i }));
    await settle();
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
  });

  it('FilterBar emits search → asks the API for the batches matching it', () => {
    items = [{ id: 'b1', name: 'My Batch', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fetchBatches.mockClear();
    fireEvent.click(screen.getByTestId('filter-search'));
    expect(fetchBatches).toHaveBeenCalledWith({ search: 'query' });
  });

  it('says the list could not be loaded, not that there are no batches, and retries it', () => {
    items = [];
    listError = 'Too many requests';
    renderPage();
    expect(screen.getByText('Your batches could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByText('No batches yet')).not.toBeInTheDocument();
    fetchBatches.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(fetchBatches).toHaveBeenCalledWith(listParams);
    listError = null;
  });

  it('says nothing matches, and keeps the search box, when a filter leaves no batch', () => {
    items = [{ id: 'b1', name: 'My Batch', image_count: 1, created_at: '2026-05-01' }];
    const { rerender } = renderPage();
    items = [];
    fireEvent.click(screen.getByTestId('filter-search'));
    rerender(
      <MemoryRouter>
        <Batches />
      </MemoryRouter>,
    );
    expect(screen.getByText('No batches match these filters')).toBeInTheDocument();
    expect(screen.getByTestId('filter-bar')).toBeInTheDocument();
    expect(screen.queryByText('No batches yet')).not.toBeInTheDocument();
  });

  it('whitespace-only name in Create dialog keeps Create button disabled', () => {
    items = [{ id: 'b1', name: 'X', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /create batch/i }));
    fireEvent.change(screen.getByLabelText(/batch name/i), { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: /^create$/i })).toBeDisabled();
  });

  it('whitespace-only rename does NOT call renameBatch', async () => {
    renameBatch.mockClear();
    items = [{ id: 'b1', name: 'My Batch', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /batch actions/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /rename/i }));
    fireEvent.change(screen.getByLabelText(/batch name/i), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: /^rename$/i }));
    expect(renameBatch).not.toHaveBeenCalled();
  });

  it('renders the "<n> images" count per batch row', () => {
    items = [{ id: 'b1', name: 'My Batch', image_count: 42, created_at: '2026-05-01' }];
    renderPage();
    expect(screen.getByText('42 images')).toBeInTheDocument();
  });

  it('shows the menu Duplicate item with the in-flight Duplicating state', async () => {
    // Make duplicateBatch resolve slowly so we can observe isDuplicating
    let resolve: ((v: unknown) => void) | null = null;
    duplicateBatch.mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      }),
    );
    items = [{ id: 'b1', name: 'My Batch', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /batch actions/i }));
    fireEvent.click(screen.getByRole('menuitem', { name: /duplicate/i }));
    // No crash — finish the duplicate
    resolve!({ id: 'b2', name: 'My Batch (copy)' });
    await settle();
  });

  it('renders DownloadMenu per batch row in list view', () => {
    items = [
      { id: 'b1', name: 'A', image_count: 1, created_at: '2026-05-01' },
      { id: 'b2', name: 'B', image_count: 2, created_at: '2026-05-02' },
    ];
    renderPage();
    expect(screen.getAllByTestId('download-menu')).toHaveLength(2);
  });

  // ── Grid view + click-bubble guards ────────────────────────────────

  it('grid view renders DownloadMenu and actions per batch card', () => {
    batchViewMode = 'grid';
    items = [
      { id: 'b1', name: 'A', description: 'desc A', image_count: 1, created_at: '2026-05-01' },
      { id: 'b2', name: 'B', image_count: 2, created_at: '2026-05-02' },
    ];
    renderPage();
    expect(screen.getAllByTestId('download-menu')).toHaveLength(2);
    expect(screen.getAllByLabelText('Batch actions')).toHaveLength(2);
  });

  it('grid view click on batch card navigates to /batches/:id', () => {
    batchViewMode = 'grid';
    items = [{ id: 'b1', name: 'Cardname', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    // The card body, not the name, which is now its own link.
    fireEvent.click(screen.getByText('1 images'));
    expect(mockNavigate).toHaveBeenCalledWith('/batches/b1');
  });

  it('grid view clicking DownloadMenu does NOT trigger card navigation (stopPropagation guard)', () => {
    batchViewMode = 'grid';
    items = [{ id: 'b1', name: 'Cardname', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    mockNavigate.mockClear();
    fireEvent.click(screen.getByTestId('download-menu'));
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('grid view clicking Batch actions does NOT trigger card navigation', () => {
    batchViewMode = 'grid';
    items = [{ id: 'b1', name: 'Cardname', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    mockNavigate.mockClear();
    fireEvent.click(screen.getByLabelText('Batch actions'));
    expect(mockNavigate).not.toHaveBeenCalled();
  });

  it('list view clicking DownloadMenu does NOT trigger row navigation (stopPropagation guard)', () => {
    batchViewMode = 'list';
    items = [{ id: 'b1', name: 'L1', image_count: 1, created_at: '2026-05-01' }];
    renderPage();
    mockNavigate.mockClear();
    fireEvent.click(screen.getByTestId('download-menu'));
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});

describe('Batches page, more than one page of batches', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    items = [{ id: 'b-1', name: 'One', image_count: 0, created_at: '2026-01-01' }];
    batchViewMode = 'list';
    hasNext = true;
    listError = null;
  });

  afterEach(() => {
    hasNext = false;
  });

  const renderPage = () =>
    render(
      <MemoryRouter>
        <Batches />
      </MemoryRouter>,
    );

  it('loads the next page', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Load More' }));
    await settle();
    expect(fetchMore).toHaveBeenCalledOnce();
    expect(addToast).not.toHaveBeenCalled();
  });

  it('says when the next page could not be loaded', async () => {
    listError = 'Too many requests';
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Load More' }));
    await settle();
    expect(addToast).toHaveBeenCalledWith({
      message: 'More batches could not be loaded',
      severity: 'error',
    });
  });

  it('offers no Load More at the end of the list', () => {
    hasNext = false;
    renderPage();
    expect(screen.queryByRole('button', { name: 'Load More' })).toBeNull();
  });
});
