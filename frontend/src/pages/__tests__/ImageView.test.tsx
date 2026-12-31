// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// ── Router state ─────────────────────────────────────────────────────────
let mockParams: { batchId?: string; id?: string } = { id: 'img-1' };
const mockNavigate = vi.fn();

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useParams: () => mockParams,
    useNavigate: () => mockNavigate,
  };
});

// ── API mocks (mutable behavior per test) ────────────────────────────────
const getImageMock = vi.fn();
const getJobMock = vi.fn();
const listImageOutputsMock = vi.fn();
const getProcessingHistoryMock = vi.fn();

vi.mock('@/api/endpoints', () => ({
  getImage: (...args: unknown[]) => getImageMock(...args),
  getJob: (...args: unknown[]) => getJobMock(...args),
  listImageOutputs: (...args: unknown[]) => listImageOutputsMock(...args),
  getProcessingHistory: (...args: unknown[]) => getProcessingHistoryMock(...args),
}));

// ── Notifications store ──────────────────────────────────────────────────
const addToast = vi.fn();
vi.mock('@/store/notifications', () => ({
  useNotificationsStore: (selector?: (s: { addToast: typeof addToast }) => unknown) => {
    const state = { addToast };
    return selector ? selector(state) : state;
  },
}));

// ── Util mocks ───────────────────────────────────────────────────────────
vi.mock('@/utils/format', () => ({
  formatDateTime: (s: string) => s,
}));

// ── Link refresh: the throttle has its own tests; here a failing image refetches at once ──
const markFetched = vi.fn();
const linkRefresh: { refetch: (() => Promise<void>) | null } = { refetch: null };
vi.mock('@/hooks/useLinkRefresh', () => ({
  useLinkRefresh: (refetch: () => Promise<void>) => {
    linkRefresh.refetch = refetch;
    return { markFetched, onLinkError: () => linkRefresh.refetch?.() };
  },
}));

// ── Heavy children stubs ─────────────────────────────────────────────────
vi.mock('@/components/ImageViewer/ImageViewer', () => ({
  default: ({ src, alt, onError }: { src: string; alt: string; onError?: () => void }) => (
    <div data-testid="image-viewer">
      Viewer: {alt} {src}
      <button type="button" data-testid="viewer-error" onClick={() => onError?.()}>
        fail
      </button>
    </div>
  ),
}));

vi.mock('@/components/ImageViewer/AttributePanel', () => ({
  default: ({ open }: { open: boolean }) =>
    open ? <div data-testid="attribute-panel">AttributePanel</div> : null,
}));

vi.mock('@/components/ImageViewer/CompareViewer', () => ({
  default: ({
    originalUrl,
    processedUrl,
    onImageError,
  }: {
    originalUrl: string;
    processedUrl: string;
    onImageError?: () => void;
  }) => (
    <div data-testid="compare-viewer">
      CompareViewer {originalUrl} {processedUrl}
      <button type="button" data-testid="compare-error" onClick={() => onImageError?.()}>
        fail
      </button>
    </div>
  ),
}));

vi.mock('@/components/ImageViewer/DifferencesPanel', () => ({
  default: () => <div data-testid="differences-panel">DifferencesPanel</div>,
}));

interface MockVariant {
  id: string;
  file_url: string | null;
}
vi.mock('@/components/ImageViewer/VariantList', () => ({
  default: ({
    onSelectVariant,
    onCompare,
  }: {
    onSelectVariant?: (v: MockVariant) => void;
    onCompare?: (v: MockVariant) => void;
  }) => (
    <div data-testid="variant-list">
      VariantList
      <button
        type="button"
        data-testid="select-variant"
        onClick={() => onSelectVariant?.({ id: 'v1', file_url: 'http://example.com/v1.jpg' })}
      >
        select
      </button>
      <button
        type="button"
        data-testid="compare-variant"
        onClick={() => onCompare?.({ id: 'v1', file_url: 'http://example.com/v1.jpg' })}
      >
        compare
      </button>
      <button
        type="button"
        data-testid="compare-second-variant"
        onClick={() => onCompare?.({ id: 'v2', file_url: 'http://example.com/v2.jpg' })}
      >
        compare second
      </button>
    </div>
  ),
}));

vi.mock('@/components/ImageViewer/VariantSelectorPane', () => ({
  default: ({
    onToggle,
    onSelect,
    variants,
  }: {
    onToggle?: () => void;
    onSelect?: (v: MockVariant) => void;
    variants?: MockVariant[];
  }) => (
    <div data-testid="variant-selector-pane">
      VariantSelectorPane
      <button type="button" data-testid="vsp-toggle" onClick={onToggle}>
        toggle
      </button>
      <button
        type="button"
        data-testid="vsp-select"
        onClick={() => onSelect?.(variants?.[0] ?? { id: 'v0', file_url: null })}
      >
        select
      </button>
    </div>
  ),
}));

import ImageView from '../ImageView';
import { setPageModule } from '@/modules';
import { settle } from '@/__tests__/settle';

function renderPage() {
  return render(
    <MemoryRouter>
      <ImageView />
    </MemoryRouter>,
  );
}

describe('ImageView page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockParams = { id: 'img-1' };
    getImageMock.mockResolvedValue({
      data: {
        id: 'img-1',
        filename: 'photo.jpg',
        file_url: 'https://example.com/photo.jpg',
      },
    });
    listImageOutputsMock.mockResolvedValue({ data: [] });
    getJobMock.mockResolvedValue({ data: { options_snapshot: {} } });
    getProcessingHistoryMock.mockResolvedValue({ data: [] });
  });

  it('renders a loading spinner initially', async () => {
    renderPage();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    // Then the image it was waiting for, and the requests that follow it
    expect(await screen.findByText('photo.jpg')).toBeInTheDocument();
    await settle();
  });

  it('renders the image filename and viewer once loaded', async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText('photo.jpg')).toBeInTheDocument();
    });
    expect(screen.getByTestId('image-viewer')).toBeInTheDocument();
  });

  it('renders the four tabs after load', async () => {
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    expect(screen.getByRole('tab', { name: 'Original' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Variants' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Compare' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'History' })).toBeInTheDocument();
  });

  it('renders the AttributePanel by default (non-compare tab)', async () => {
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    expect(screen.getByTestId('attribute-panel')).toBeInTheDocument();
  });

  it('renders the "Image not found" state when getImage rejects', async () => {
    getImageMock.mockRejectedValueOnce(new Error('boom'));
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(/image not found/i)).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /go back/i })).toBeInTheDocument();
  });

  it('switches to the Variants tab and renders VariantList', async () => {
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('tab', { name: 'Variants' }));
    expect(screen.getByTestId('variant-list')).toBeInTheDocument();
    // The requests the page and the tab started land before the test ends
    await settle();
    expect(screen.getByTestId('variant-list')).toBeInTheDocument();
  });

  it('switches to the History tab and shows the "no history" message when empty', async () => {
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('tab', { name: 'History' }));
    await waitFor(() => {
      expect(screen.getByText(/no processing history for this image/i)).toBeInTheDocument();
    });
  });

  it('navigates back to /images when back is clicked without a batchId', async () => {
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('button', { name: /go back/i }));
    expect(mockNavigate).toHaveBeenCalledWith('/images');
  });

  it('navigates back to /batches/:batchId when back is clicked with a batchId', async () => {
    mockParams = { batchId: 'batch-1', id: 'img-1' };
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('button', { name: /go back/i }));
    expect(mockNavigate).toHaveBeenCalledWith('/batches/batch-1');
  });

  // ── Deeper coverage ────────────────────────────────────────────────

  it('switches to the Compare tab and loads variants via listImageOutputs', async () => {
    listImageOutputsMock.mockResolvedValueOnce({
      data: [
        {
          id: 'out-1',
          source: 'img-1',
          job: 'job-1',
          file_url: 'http://example.com/processed.jpg',
          preset_label: 'Web',
          format: 'jpeg',
          width: 800,
          height: 600,
          file_size: 100000,
          quality: 85,
          ai_detection_score: 0.2,
          ai_detection_engine: 'internal',
          ai_score_details: null,
          exif_data: null,
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
    });
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('tab', { name: 'Compare' }));
    await waitFor(() => expect(listImageOutputsMock).toHaveBeenCalledWith('img-1'));
  });

  it('shows the "no variants for comparison" message on Compare tab when no variants are loaded', async () => {
    listImageOutputsMock.mockResolvedValueOnce({ data: [] });
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('tab', { name: 'Compare' }));
    await waitFor(() => {
      expect(
        screen.getByText(/no processed variants available for comparison/i),
      ).toBeInTheDocument();
    });
  });

  it('renders history entries when the History tab fetches non-empty data', async () => {
    getProcessingHistoryMock.mockResolvedValueOnce({
      data: [
        {
          id: 'h1',
          operation: 'Resize to 800x600',
          status: 'success',
          duration_ms: 250,
          error_message: null,
          created_at: '2026-01-01T00:00:00Z',
        },
        {
          id: 'h2',
          operation: 'watermark',
          status: 'failed',
          duration_ms: 50,
          error_message: 'Bad input',
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
    });
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('tab', { name: 'History' }));
    await waitFor(() => {
      expect(screen.getByText('Resize to 800x600')).toBeInTheDocument();
    });
    expect(screen.getByText('watermark')).toBeInTheDocument();
    // Duration rendered for the success row
    expect(screen.getByText('250ms')).toBeInTheDocument();
  });

  it('says why an upscale step fell back to Lanczos', async () => {
    getProcessingHistoryMock.mockResolvedValueOnce({
      data: [
        {
          id: 'h1',
          operation: 'upscale',
          status: 'success',
          duration_ms: 250,
          error_message: null,
          created_at: '2026-01-01T00:00:00Z',
          parameters: {
            scale: 2,
            backend: 'lanczos',
            reason_code: 'input_too_large',
            reason: 'The input is over 2 MP.',
          },
        },
        {
          id: 'h2',
          operation: 'upscale',
          status: 'success',
          duration_ms: 250,
          error_message: null,
          created_at: '2026-01-01T00:00:00Z',
          parameters: { scale: 2, backend: 'realesrgan', tiles: 4 },
        },
      ],
    });
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('tab', { name: 'History' }));
    expect(
      await screen.findByText(
        /Enlarged with Lanczos instead of the AI upscaler: The input is over 2 MP\./,
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('note')).toHaveLength(1);
  });

  it('emits an error toast when getProcessingHistory rejects', async () => {
    getProcessingHistoryMock.mockRejectedValueOnce(new Error('500'));
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('tab', { name: 'History' }));
    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
    });
  });

  it('emits an error toast when listImageOutputs rejects after switching to Variants', async () => {
    listImageOutputsMock.mockRejectedValueOnce(new Error('500'));
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('tab', { name: 'Variants' }));
    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
    });
  });

  it('emits an error toast when getImage rejects', async () => {
    getImageMock.mockRejectedValueOnce(new Error('boom'));
    renderPage();
    await waitFor(() => {
      expect(addToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
    });
  });

  it('toggles the details panel via the Info button (non-compare tabs)', async () => {
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    // AttributePanel is visible by default (panelOpen=true)
    expect(screen.getByTestId('attribute-panel')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /toggle details panel/i }));
    // After click, panelOpen=false → AttributePanel mock renders null
    expect(screen.queryByTestId('attribute-panel')).not.toBeInTheDocument();
  });

  it('Compare tab hides the Toggle details panel button', async () => {
    listImageOutputsMock.mockResolvedValueOnce({ data: [] });
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('tab', { name: 'Compare' }));
    expect(screen.queryByRole('button', { name: /toggle details panel/i })).not.toBeInTheDocument();
    // The outputs request the tab started lands before the test ends
    await settle();
    expect(screen.queryByRole('button', { name: /toggle details panel/i })).not.toBeInTheDocument();
  });

  it('does not call getImage when id param is undefined', async () => {
    mockParams = {};
    getImageMock.mockClear();
    renderPage();
    await settle();
    expect(getImageMock).not.toHaveBeenCalled();
  });

  // ── Variant interaction coverage ────────────────────────────────────

  it('clicking "select" on VariantList switches to Compare tab with the variant', async () => {
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('tab', { name: 'Variants' }));
    fireEvent.click(screen.getByTestId('select-variant'));
    // Now we should be on Compare tab — VariantSelectorPane appears
    await waitFor(() => {
      expect(screen.queryByTestId('variant-list')).not.toBeInTheDocument();
    });
  });

  it('clicking "compare" on VariantList switches to Compare tab', async () => {
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('tab', { name: 'Variants' }));
    fireEvent.click(screen.getByTestId('compare-variant'));
    await waitFor(() => {
      expect(screen.queryByTestId('variant-list')).not.toBeInTheDocument();
    });
  });

  // VariantList's own fetch shows the cards, so Compare on one can come before the page's fetch answers.
  it('keeps the variant chosen on a card when the page’s own variants arrive later', async () => {
    let answer!: (value: { data: MockVariant[] }) => void;
    listImageOutputsMock.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('tab', { name: 'Variants' }));
    fireEvent.click(screen.getByTestId('compare-second-variant'));
    expect(screen.getByTestId('compare-viewer')).toHaveTextContent('http://example.com/v2.jpg');

    await act(async () => {
      answer({
        data: [
          { id: 'v1', file_url: 'http://example.com/v1.jpg' },
          { id: 'v2', file_url: 'http://example.com/v2.jpg' },
        ],
      });
    });
    expect(screen.getByTestId('compare-viewer')).toHaveTextContent('http://example.com/v2.jpg');
    expect(screen.getByTestId('compare-viewer')).not.toHaveTextContent('v1.jpg');
  });

  it('opens Compare on the newest variant when none was chosen', async () => {
    listImageOutputsMock.mockResolvedValueOnce({
      data: [
        { id: 'v1', file_url: 'http://example.com/v1.jpg' },
        { id: 'v2', file_url: 'http://example.com/v2.jpg' },
      ],
    });
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('tab', { name: 'Compare' }));
    expect(await screen.findByTestId('compare-viewer')).toHaveTextContent(
      'http://example.com/v1.jpg',
    );
  });

  it('Compare tab with a loaded variant renders the VariantSelectorPane and CompareViewer', async () => {
    listImageOutputsMock.mockResolvedValueOnce({
      data: [
        {
          id: 'out-1',
          source: 'img-1',
          job: 'job-1',
          file_url: 'http://example.com/processed.jpg',
          preset_label: 'Web',
          format: 'jpeg',
          width: 800,
          height: 600,
          file_size: 100000,
          quality: 85,
          ai_detection_score: 0.2,
          ai_detection_engine: 'internal',
          ai_score_details: null,
          exif_data: null,
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
    });
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('tab', { name: 'Compare' }));
    await waitFor(() => {
      expect(screen.getByTestId('variant-selector-pane')).toBeInTheDocument();
    });
    expect(screen.getByTestId('compare-viewer')).toBeInTheDocument();
    expect(screen.getByTestId('differences-panel')).toBeInTheDocument();
    // Nothing on the page shows the options of the job it came from
    expect(getJobMock).not.toHaveBeenCalled();
  });

  it('asks for the options of the variant’s job where a module shows them', async () => {
    setPageModule({ AppliedSection: () => null });
    listImageOutputsMock.mockResolvedValueOnce({
      data: [{ id: 'out-1', source: 'img-1', job: 'job-1', file_url: 'http://example.com/a.jpg' }],
    });
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('tab', { name: 'Compare' }));
    await screen.findByTestId('differences-panel');
    await waitFor(() => expect(getJobMock).toHaveBeenCalledExactlyOnceWith('job-1'));
    setPageModule({});
  });

  it('history items render the duration when > 0 and skip when duration is 0', async () => {
    getProcessingHistoryMock.mockResolvedValueOnce({
      data: [
        {
          id: 'h1',
          operation: 'Op with duration',
          status: 'success',
          duration_ms: 100,
          error_message: null,
          created_at: '2026-01-01T00:00:00Z',
        },
        {
          id: 'h2',
          operation: 'Op without duration',
          status: 'success',
          duration_ms: 0,
          error_message: null,
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
    });
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('tab', { name: 'History' }));
    await waitFor(() => {
      expect(screen.getByText('100ms')).toBeInTheDocument();
    });
    // Op without duration does NOT render an "0ms" line (duration_ms > 0 guard)
    expect(screen.queryByText('0ms')).not.toBeInTheDocument();
  });

  // ── Expiring image links ───────────────────────────────────────────

  function imageResponse(id: string, fileUrl: string) {
    return { data: { id, filename: `${id}.jpg`, file_url: fileUrl } };
  }

  function outputsResponse(fileUrl: string) {
    return { data: [{ id: 'out-1', source: 'img-1', job: 'job-1', file_url: fileUrl }] };
  }

  it('marks the links fetched when the image arrives', async () => {
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    expect(markFetched).toHaveBeenCalledTimes(1);
  });

  it('fetches the image again when the original fails to load', async () => {
    getImageMock
      .mockResolvedValueOnce(imageResponse('img-1', 'https://example.com/old.jpg'))
      .mockResolvedValueOnce(imageResponse('img-1', 'https://example.com/new.jpg'));
    renderPage();
    await screen.findByText(/old\.jpg/);
    fireEvent.click(screen.getByTestId('viewer-error'));
    await screen.findByText(/new\.jpg/);
    expect(getImageMock).toHaveBeenCalledTimes(2);
    // The variants were never loaded, so there is nothing else to refresh.
    expect(listImageOutputsMock).not.toHaveBeenCalled();
  });

  it('fetches the variants again too once they are loaded', async () => {
    listImageOutputsMock
      .mockResolvedValueOnce(outputsResponse('https://example.com/v-old.jpg'))
      .mockResolvedValueOnce(outputsResponse('https://example.com/v-new.jpg'));
    renderPage();
    await waitFor(() => screen.getByText('photo.jpg'));
    fireEvent.click(screen.getByRole('tab', { name: 'Compare' }));
    await screen.findByText(/v-old\.jpg/);
    fireEvent.click(screen.getByTestId('compare-error'));
    await screen.findByText(/v-new\.jpg/);
    expect(getImageMock).toHaveBeenCalledTimes(2);
    expect(listImageOutputsMock).toHaveBeenCalledTimes(2);
  });

  it('drops a refresh that lands after the page moved to another image', async () => {
    let finish!: (value: unknown) => void;
    getImageMock
      .mockResolvedValueOnce(imageResponse('img-1', 'https://example.com/one.jpg'))
      .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)))
      .mockResolvedValueOnce(imageResponse('img-2', 'https://example.com/two.jpg'));
    const { rerender } = renderPage();
    await screen.findByText(/one\.jpg/);
    fireEvent.click(screen.getByTestId('viewer-error'));

    mockParams = { id: 'img-2' };
    rerender(
      <MemoryRouter>
        <ImageView />
      </MemoryRouter>,
    );
    await screen.findByText(/two\.jpg/);
    await act(async () => {
      finish(imageResponse('img-1', 'https://example.com/late.jpg'));
    });
    expect(screen.queryByText(/late\.jpg/)).not.toBeInTheDocument();
    expect(screen.getByText(/two\.jpg/)).toBeInTheDocument();
  });

  it('does not refetch without an image id', async () => {
    mockParams = {};
    renderPage();
    await act(async () => {
      await linkRefresh.refetch?.();
    });
    expect(getImageMock).not.toHaveBeenCalled();
  });
});

// An original no browser draws has no file_url until its thumbnails exist; the page polls for it.
describe('ImageView page, an image before its preview exists', () => {
  const TIFF = {
    id: 'img-1',
    filename: 'scan.tif',
    content_type: 'image/tiff',
    file_url: null as string | null,
  };

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mockParams = { id: 'img-1' };
    getImageMock.mockReset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('says the preview is pending, asks again every 5 s, and shows it once it exists', async () => {
    getImageMock
      .mockResolvedValueOnce({ data: TIFF })
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({
        data: { ...TIFF, file_url: 'https://example.com/thumb_400.webp' },
      });
    renderPage();
    await advance(0);
    expect(screen.getByRole('status')).toHaveTextContent(/once it has been made/);
    expect(screen.queryByTestId('image-viewer')).not.toBeInTheDocument();

    // A failed poll doesn't stop the polling.
    await advance(5000);
    expect(getImageMock).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status')).toBeInTheDocument();

    await advance(5000);
    expect(getImageMock).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('image-viewer')).toHaveTextContent('thumb_400.webp');
    expect(screen.getByTestId('preview-note')).toHaveTextContent(
      /A preview of the TIFF file. Download the original/,
    );

    await advance(30000);
    expect(getImageMock).toHaveBeenCalledTimes(3);
  });

  it('stops asking after two minutes and says to reload', async () => {
    getImageMock.mockResolvedValue({ data: TIFF });
    renderPage();
    await advance(0);
    for (let poll = 0; poll < 24; poll += 1) {
      await advance(5000);
    }
    expect(getImageMock).toHaveBeenCalledTimes(25);
    expect(screen.getByRole('status')).toHaveTextContent(/Reload the page/);

    await advance(60000);
    expect(getImageMock).toHaveBeenCalledTimes(25);
  });

  it('drops a poll that answers after the page is gone, and asks no more', async () => {
    let answer!: (value: { data: typeof TIFF }) => void;
    getImageMock
      .mockResolvedValueOnce({ data: TIFF })
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const { unmount } = renderPage();
    await advance(0);
    await advance(5000);
    expect(getImageMock).toHaveBeenCalledTimes(2);
    unmount();
    await act(async () => {
      answer({ data: { ...TIFF, file_url: 'https://example.com/late.webp' } });
    });
    await advance(30000);
    expect(getImageMock).toHaveBeenCalledTimes(2);
  });

  it('has a module’s words for a file type of its own', async () => {
    setPageModule({
      fileTypeWords: ({ content_type }) =>
        content_type === 'image/x-sketch' ? { name: 'sketch', pending: 'Drawing it.' } : null,
    });
    const sketch = { ...TIFF, filename: 'tree.sketch', content_type: 'image/x-sketch' };
    getImageMock
      .mockResolvedValueOnce({ data: sketch })
      .mockResolvedValueOnce({ data: { ...sketch, file_url: 'https://example.com/a.webp' } });
    renderPage();
    await advance(0);
    expect(screen.getByRole('status')).toHaveTextContent('Drawing it.');
    await advance(5000);
    expect(screen.getByTestId('preview-note')).toHaveTextContent(/A preview of the sketch file/);
    setPageModule({});
  });

  it('never polls for an image that needs none, and says it has no preview', async () => {
    getImageMock.mockResolvedValue({
      data: { id: 'img-1', filename: 'a.jpg', content_type: 'image/jpeg', file_url: null },
    });
    renderPage();
    await advance(0);
    expect(screen.getByRole('status')).toHaveTextContent('This image has no preview.');
    await advance(30000);
    expect(getImageMock).toHaveBeenCalledTimes(1);
  });
});
