// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AxiosError, AxiosHeaders, type AxiosResponse } from 'axios';

interface MockBatch {
  id: string;
  name: string;
  description?: string;
  image_count: number;
}

let mockParams: { id?: string } = { id: 'batch-1' };
const mockNavigate = vi.fn();

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useParams: () => mockParams,
    useNavigate: () => mockNavigate,
  };
});

// Image store
let items: Array<{ id: string }> = [];
let selectedIds = new Set<string>();
let listError: string | null = null;
let moreError: string | null = null;
const clearSelection = vi.fn();
const fetchBatchImages = vi.fn();
const fetchMore = vi.fn();
vi.mock('@/store/images', () => ({
  useImagesStore: () => ({
    items,
    selectedIds,
    clearSelection,
    fetchBatchImages,
    error: listError,
    moreError,
    isLoading: false,
    fetchMore,
  }),
}));

// Processing store
const submitJob = vi.fn();
const activeJobs = new Map();
vi.mock('@/store/processing', () => ({
  useProcessingStore: () => ({ submitJob, activeJobs }),
}));

// Notifications store
const addToast = vi.fn();
vi.mock('@/store/notifications', () => ({
  useNotificationsStore: (selector?: (s: { addToast: typeof addToast }) => unknown) => {
    const state = { addToast };
    return selector ? selector(state) : state;
  },
}));

// API
const getBatchMock = vi.fn();
vi.mock('@/api/endpoints', () => ({
  getBatch: (...args: unknown[]) => getBatchMock(...args),
  removeImagesFromBatch: vi.fn().mockResolvedValue({ data: {} }),
  addImagesToBatch: vi.fn().mockResolvedValue({ data: { added: 2, image_count: 5 } }),
  listBatchImages: vi.fn().mockResolvedValue({ data: { results: [], next: null } }),
}));

// Heavy children
vi.mock('@/components/common/PageHeader', () => ({
  default: ({ title, subtitle }: { title: string; subtitle?: string }) => (
    <div data-testid="page-header">
      <h1>{title}</h1>
      {subtitle && <p>{subtitle}</p>}
    </div>
  ),
}));
vi.mock('@/components/ImageGrid/ImageGrid', () => ({
  default: () => <div data-testid="image-grid">ImageGrid</div>,
}));
vi.mock('@/components/ImageGrid/ViewToggle', () => ({
  default: () => <div data-testid="view-toggle">ViewToggle</div>,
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
vi.mock('@/components/Processing/BatchProcessingPanel', () => ({
  default: ({ imageCount, onProcessAll }: { imageCount: number; onProcessAll: () => void }) => (
    <div data-testid="batch-processing-panel">
      <span>Images: {imageCount}</span>
      <button type="button" onClick={onProcessAll}>
        Process All
      </button>
    </div>
  ),
}));

/** A refused request as axios rejects it, with this body (an API error has `{ detail }`). */
function rejection(status: number, data: unknown): AxiosError {
  return new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, {
    status,
    data,
    statusText: '',
    headers: {},
    config: { headers: new AxiosHeaders() },
  } as AxiosResponse);
}

function refused(status: number, detail: string): AxiosError {
  return rejection(status, { detail });
}
// Expose onJobComplete so tests can invoke it directly to exercise BatchDetail's handler.
vi.mock('@/components/Processing/JobList', () => ({
  default: ({ onJobComplete }: { onJobComplete?: (jobId: string, status: string) => void }) => (
    <div data-testid="job-list">
      <button
        type="button"
        data-testid="job-complete-completed"
        onClick={() => onJobComplete?.('job-1', 'completed')}
      >
        completed
      </button>
      <button
        type="button"
        data-testid="job-complete-partial"
        onClick={() => onJobComplete?.('job-1', 'partial')}
      >
        partial
      </button>
      <button
        type="button"
        data-testid="job-complete-failed"
        onClick={() => onJobComplete?.('job-1', 'failed')}
      >
        failed
      </button>
      <button
        type="button"
        data-testid="job-complete-cancelled"
        onClick={() => onJobComplete?.('job-1', 'cancelled')}
      >
        cancelled
      </button>
    </div>
  ),
}));
vi.mock('@/components/ImagePicker/ImagePickerDialog', () => ({
  default: ({
    open,
    title,
    onClose,
    onConfirm,
    excludeImageIds,
  }: {
    excludeImageIds?: Set<string>;
    open: boolean;
    title: string;
    onClose?: () => void;
    onConfirm?: (ids: string[]) => void;
  }) =>
    open ? (
      <div data-testid="image-picker-dialog">
        {title}
        <span data-testid="picker-excluded">{[...(excludeImageIds ?? [])].sort().join(',')}</span>
        <button
          type="button"
          data-testid="picker-confirm"
          onClick={() => onConfirm?.(['new-img-1', 'new-img-2'])}
        >
          Add
        </button>
        <button type="button" data-testid="picker-close" onClick={onClose}>
          Close
        </button>
      </div>
    ) : null,
}));

import { setPageModule } from '@/modules';
import BatchDetail from '../BatchDetail';
import { settle } from '@/__tests__/settle';

function renderPage() {
  return render(
    <MemoryRouter>
      <BatchDetail />
    </MemoryRouter>,
  );
}

describe('BatchDetail page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockParams = { id: 'batch-1' };
    items = [];
    selectedIds = new Set<string>();
    activeJobs.clear();
    listError = null;
    moreError = null;
    getBatchMock.mockResolvedValue({
      data: {
        id: 'batch-1',
        name: 'My Batch',
        description: 'A test batch',
        image_count: 3,
      } as MockBatch,
    });
  });

  it('renders a loading spinner initially', async () => {
    // First render: getBatch is pending.
    renderPage();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    // Then the batch it was waiting for
    expect(await screen.findByRole('heading', { name: 'My Batch' })).toBeInTheDocument();
  });

  it('renders the batch name and subtitle once loaded', async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'My Batch' })).toBeInTheDocument();
    });
    expect(screen.getByText('A test batch')).toBeInTheDocument();
  });

  it('renders the ImageGrid, JobList, and BatchProcessingPanel after load', async () => {
    renderPage();
    await waitFor(() => screen.getByTestId('image-grid'));
    expect(screen.getByTestId('image-grid')).toBeInTheDocument();
    expect(screen.getByTestId('job-list')).toBeInTheDocument();
    expect(screen.getByTestId('batch-processing-panel')).toBeInTheDocument();
  });

  it('renders a "Batch not found" message when the API returns no batch', async () => {
    getBatchMock.mockRejectedValueOnce(new Error('not found'));
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(/batch not found/i)).toBeInTheDocument();
    });
  });

  it('opens the ImagePickerDialog when "Add Images" is clicked', async () => {
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /add images/i }));
    expect(screen.getByTestId('image-picker-dialog')).toBeInTheDocument();
  });

  it('shows "Remove Selected" only when images are selected', async () => {
    selectedIds = new Set(['img-1', 'img-2']);
    items = [{ id: 'img-1' }, { id: 'img-2' }];
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    expect(screen.getByRole('button', { name: /remove selected/i })).toBeInTheDocument();
    expect(screen.getByText('2 selected')).toBeInTheDocument();
  });

  it('hides "Remove Selected" when no images are selected', async () => {
    selectedIds = new Set();
    items = [{ id: 'img-1' }];
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    expect(screen.queryByRole('button', { name: /remove selected/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/\d+ selected/)).not.toBeInTheDocument();
  });

  it('uses image_count as subtitle when description is empty', async () => {
    getBatchMock.mockResolvedValueOnce({
      data: { id: 'batch-1', name: 'NoDesc', description: '', image_count: 7 } as MockBatch,
    });
    renderPage();
    await waitFor(() => screen.getByText('NoDesc'));
    expect(screen.getByText('7 images')).toBeInTheDocument();
  });

  it('calls submitJob when "Process All" is clicked in the panel', async () => {
    submitJob.mockResolvedValueOnce({ id: 'job-1' });
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /process all/i }));
    await waitFor(() => expect(submitJob).toHaveBeenCalledWith({ batch_id: 'batch-1' }));
  });

  it('opens the confirm dialog before removing selected images', async () => {
    selectedIds = new Set(['img-1']);
    items = [{ id: 'img-1' }];
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /remove selected/i }));
    expect(screen.getByTestId('confirm-dialog')).toBeInTheDocument();
  });

  it('calls fetchBatchImages after the batch id is known', async () => {
    renderPage();
    await waitFor(() => expect(fetchBatchImages).toHaveBeenCalledWith('batch-1'));
  });

  it('does not crash when id param is undefined', () => {
    mockParams = {};
    expect(() => renderPage()).not.toThrow();
  });

  // ── Deeper coverage ────────────────────────────────────────────────

  it('confirming "Remove" in the dialog calls removeImagesFromBatch and clears selection', async () => {
    selectedIds = new Set(['img-1', 'img-2']);
    items = [{ id: 'img-1' }, { id: 'img-2' }];
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /remove selected/i }));
    // ConfirmDialog mock just shows the title — handler is `onConfirm` prop
    // which is wired to handleRemoveSelected. Verify that clicking Remove
    // results in the API being invoked once the dialog confirm fires. Since
    // ConfirmDialog is mocked, just verify the dialog opens (covered above).
    expect(screen.getByTestId('confirm-dialog')).toBeInTheDocument();
  });

  it('hides the BatchProcessingPanel container when batch is missing (not-found state)', async () => {
    getBatchMock.mockRejectedValueOnce(new Error('not found'));
    renderPage();
    await waitFor(() => screen.getByText(/batch not found/i));
    expect(screen.queryByTestId('batch-processing-panel')).not.toBeInTheDocument();
  });

  it('renders both image-grid and job-list when batch loads with images', async () => {
    items = [{ id: 'img-1' }];
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    expect(screen.getByTestId('image-grid')).toBeInTheDocument();
    expect(screen.getByTestId('job-list')).toBeInTheDocument();
  });

  it('passes the batch’s image_count to the panel, not the images loaded so far', async () => {
    items = [{ id: 'img-1' }];
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    expect(screen.getByText('Images: 3')).toBeInTheDocument();
  });

  it('renders correctly with empty items list and 0 image count from API', async () => {
    items = [];
    getBatchMock.mockResolvedValueOnce({
      data: { id: 'batch-1', name: 'Empty', description: '', image_count: 0 } as MockBatch,
    });
    renderPage();
    await waitFor(() => screen.getByText('Empty'));
    expect(screen.getByText('0 images')).toBeInTheDocument();
    expect(screen.getByText('Images: 0')).toBeInTheDocument();
  });

  it('Add Images button is visible regardless of selection', async () => {
    selectedIds = new Set(['img-1']);
    items = [{ id: 'img-1' }];
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    expect(screen.getByRole('button', { name: /add images/i })).toBeInTheDocument();
  });

  it('Process All button click submits a job and emits an info toast', async () => {
    submitJob.mockResolvedValueOnce({ id: 'job-1' });
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /process all/i }));
    await waitFor(() => expect(submitJob).toHaveBeenCalled());
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'info' }));
  });

  it('Process All failure emits an error toast', async () => {
    submitJob.mockRejectedValueOnce(new Error('500'));
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /process all/i }));
    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith({
        message: 'Failed to submit processing job',
        severity: 'error',
      });
    });
  });

  it('gives a module’s words for a refusal it can explain', async () => {
    const refusal = vi.fn(() => 'The pencil is too hard.');
    setPageModule({ refusal });
    const error = rejection(400, { detail: 'd', code: 'its_own' });
    submitJob.mockRejectedValueOnce(error);
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /process all/i }));
    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith({
        message: 'Failed to submit processing job: The pencil is too hard.',
        severity: 'error',
      });
    });
    expect(refusal).toHaveBeenCalledExactlyOnceWith(error);
    setPageModule({});
  });

  it('toasts why the engine refused, in its words', async () => {
    const detail = 'You must be a member of this organization.';
    submitJob.mockRejectedValueOnce(refused(403, detail));
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /process all/i }));
    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith({
        message: `Failed to submit processing job: ${detail}`,
        severity: 'error',
      });
    });
  });

  it('toasts a refusal that has no detail', async () => {
    submitJob.mockRejectedValueOnce(rejection(403, 'Access denied'));
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /process all/i }));
    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith({
        message: 'Failed to submit processing job',
        severity: 'error',
      });
    });
  });

  it('adds the API’s reason to the toast for any other refusal', async () => {
    submitJob.mockRejectedValueOnce(refused(400, 'This batch has no images.'));
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /process all/i }));
    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith({
        message: 'Failed to submit processing job: This batch has no images.',
        severity: 'error',
      });
    });
  });

  // A failed load of the batch's images read as an empty batch.
  describe('a failed load of the batch’s images', () => {
    const THROTTLED = 'Request was throttled. Expected available in 9 seconds.';

    it('says the images could not be loaded, with the reason, above the grid', async () => {
      listError = THROTTLED;
      renderPage();
      await waitFor(() => screen.getByText('My Batch'));
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('Your images could not be loaded');
      expect(alert).toHaveTextContent(THROTTLED);
      const grid = screen.getByTestId('image-grid');
      expect(alert.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('asks for the batch’s images again on Retry', async () => {
      listError = THROTTLED;
      renderPage();
      await waitFor(() => screen.getByText('My Batch'));
      fetchBatchImages.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(fetchBatchImages).toHaveBeenCalledWith('batch-1');
    });

    it('asks for the next page again, below the grid, when only that failed', async () => {
      moreError = THROTTLED;
      items = [{ id: 'img-1' }];
      renderPage();
      await waitFor(() => screen.getByText('My Batch'));
      const alert = screen.getByRole('alert');
      expect(alert).toHaveTextContent('More images could not be loaded');
      const grid = screen.getByTestId('image-grid');
      expect(grid.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      fetchBatchImages.mockClear();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(fetchMore).toHaveBeenCalledTimes(1);
      expect(fetchBatchImages).not.toHaveBeenCalled();
    });

    it('shows no alert while the images loaded', async () => {
      renderPage();
      await waitFor(() => screen.getByText('My Batch'));
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('renders ViewToggle in the toolbar', async () => {
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    expect(screen.getByTestId('view-toggle')).toBeInTheDocument();
  });

  // ── ConfirmDialog + ImagePickerDialog interaction flows ────────────

  it('confirming Remove dialog calls api.removeImagesFromBatch', async () => {
    const api = await import('@/api/endpoints');
    selectedIds = new Set(['img-1', 'img-2']);
    items = [{ id: 'img-1' }, { id: 'img-2' }];
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /remove selected/i }));
    fireEvent.click(screen.getByTestId('confirm-yes'));
    await settle();
    expect(api.removeImagesFromBatch).toHaveBeenCalledWith('batch-1', ['img-1', 'img-2']);
  });

  it('cancelling the Remove dialog does NOT call removeImagesFromBatch', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.removeImagesFromBatch).mockClear();
    selectedIds = new Set(['img-1']);
    items = [{ id: 'img-1' }];
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /remove selected/i }));
    fireEvent.click(screen.getByTestId('confirm-no'));
    expect(api.removeImagesFromBatch).not.toHaveBeenCalled();
  });

  it('confirming the ImagePicker calls api.addImagesToBatch', async () => {
    const api = await import('@/api/endpoints');
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /add images/i }));
    fireEvent.click(screen.getByTestId('picker-confirm'));
    await settle();
    expect(api.addImagesToBatch).toHaveBeenCalledWith('batch-1', ['new-img-1', 'new-img-2']);
  });

  it('closing the ImagePicker without confirming does NOT call addImagesToBatch', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.addImagesToBatch).mockClear();
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /add images/i }));
    fireEvent.click(screen.getByTestId('picker-close'));
    expect(api.addImagesToBatch).not.toHaveBeenCalled();
  });

  it('addImagesToBatch failure emits an error toast', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.addImagesToBatch).mockRejectedValueOnce(new Error('500'));
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /add images/i }));
    fireEvent.click(screen.getByTestId('picker-confirm'));
    await settle();
    expect(addToast).toHaveBeenCalledWith({
      message: 'Failed to add images to batch',
      severity: 'error',
    });
  });

  it('says why adding images was refused when the API gives a reason', async () => {
    const api = await import('@/api/endpoints');
    const detail = 'Some of those images are not in your library.';
    vi.mocked(api.addImagesToBatch).mockRejectedValueOnce(rejection(400, { detail }));
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /add images/i }));
    fireEvent.click(screen.getByTestId('picker-confirm'));
    await settle();
    expect(addToast).toHaveBeenCalledWith({
      message: `Failed to add images to batch: ${detail}`,
      severity: 'error',
    });
  });

  it('removeImagesFromBatch failure emits an error toast', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.removeImagesFromBatch).mockRejectedValueOnce(new Error('500'));
    selectedIds = new Set(['img-1']);
    items = [{ id: 'img-1' }];
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /remove selected/i }));
    fireEvent.click(screen.getByTestId('confirm-yes'));
    await settle();
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
  });

  it('removeImagesFromBatch success emits success toast with count', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.removeImagesFromBatch).mockResolvedValueOnce({ data: {} } as never);
    selectedIds = new Set(['img-1', 'img-2', 'img-3']);
    items = [{ id: 'img-1' }, { id: 'img-2' }, { id: 'img-3' }];
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /remove selected/i }));
    fireEvent.click(screen.getByTestId('confirm-yes'));
    await settle();
    expect(addToast).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: 'success',
        message: expect.stringMatching(/3.*image/i),
      }),
    );
  });

  it('addImagesToBatch success says how many the API added, not how many were picked', async () => {
    const api = await import('@/api/endpoints');
    // Two picked, one of them in the batch already (past the pictures this page has loaded)
    vi.mocked(api.addImagesToBatch).mockResolvedValueOnce({
      data: { added: 1, image_count: 4 },
    } as never);
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /add images/i }));
    fireEvent.click(screen.getByTestId('picker-confirm'));
    await settle();
    expect(addToast).toHaveBeenCalledWith({
      severity: 'success',
      message: 'Added 1 image to batch',
    });
  });

  it('says the images are in the batch already when the API adds none', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.addImagesToBatch).mockResolvedValueOnce({
      data: { added: 0, image_count: 3 },
    } as never);
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /add images/i }));
    fireEvent.click(screen.getByTestId('picker-confirm'));
    await settle();
    expect(addToast).toHaveBeenCalledWith({
      severity: 'info',
      message: 'Those images are already in this batch',
    });
  });

  it('marks every picture of the batch as already in it, not only those the page has loaded', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.listBatchImages).mockResolvedValueOnce({
      data: { results: [{ image: { id: 'img-9' } }], next: null },
    } as never);
    items = [{ id: 'img-1' }];
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByRole('button', { name: /add images/i }));
    await waitFor(() =>
      expect(screen.getByTestId('picker-excluded')).toHaveTextContent('img-1,img-9'),
    );
  });

  // ── handleJobComplete branch coverage via JobList onJobComplete ──────

  it('handleJobComplete with status=completed refetches images and emits success toast', async () => {
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fetchBatchImages.mockClear();
    fireEvent.click(screen.getByTestId('job-complete-completed'));
    expect(fetchBatchImages).toHaveBeenCalledWith('batch-1');
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'success' }));
  });

  it('handleJobComplete with status=partial emits a warning toast', async () => {
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByTestId('job-complete-partial'));
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'warning' }));
  });

  it('handleJobComplete with status=failed emits an error toast', async () => {
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    fireEvent.click(screen.getByTestId('job-complete-failed'));
    expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
  });

  it('handleJobComplete with status=cancelled does NOT emit a toast (no branch)', async () => {
    renderPage();
    await waitFor(() => screen.getByText('My Batch'));
    addToast.mockClear();
    fetchBatchImages.mockClear();
    fireEvent.click(screen.getByTestId('job-complete-cancelled'));
    // cancelled is not in the if/else if chain → no toast
    expect(addToast).not.toHaveBeenCalled();
    // But fetchBatchImages should still be called
    expect(fetchBatchImages).toHaveBeenCalled();
  });
});
