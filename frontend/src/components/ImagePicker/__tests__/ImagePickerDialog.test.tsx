// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import ImagePickerDialog from '../ImagePickerDialog';
import * as api from '@/api/endpoints';
import type { Image, PaginatedResponse } from '@/types';

vi.mock('@/api/endpoints', () => ({
  listImages: vi.fn(),
}));

const mockImages: Image[] = [
  {
    id: 'img-1',
    organization: 1,
    uploaded_by: 1,
    uploaded_by_username: 'user1',
    folder: null,
    filename: 'photo1.jpg',
    content_type: 'image/jpeg',
    file_url: '/images/1/file/',
    thumbnail_url: '/images/1/thumb/',
    thumbnails: { '96': null, '200': null, '400': null },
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
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 'img-2',
    organization: 1,
    uploaded_by: 1,
    uploaded_by_username: 'user1',
    folder: null,
    filename: 'photo2.png',
    content_type: 'image/png',
    file_url: '/images/2/file/',
    thumbnail_url: '/images/2/thumb/',
    thumbnails: { '96': null, '200': null, '400': null },
    file_size: 2048,
    width: 1920,
    height: 1080,
    ai_detection_score: null,
    ai_detection_engine: null,
    ai_score_updated_at: null,
    ai_score_details: null,
    tags: [],
    exif_data: null,
    notes: '',
    is_deleted: false,
    outputs_count: 0,
    created_at: '2026-01-02T00:00:00Z',
  },
  {
    id: 'img-3',
    organization: 1,
    uploaded_by: 1,
    uploaded_by_username: 'user1',
    folder: null,
    filename: 'photo3.webp',
    content_type: 'image/webp',
    file_url: '/images/3/file/',
    thumbnail_url: '/images/3/thumb/',
    thumbnails: { '96': null, '200': null, '400': null },
    file_size: 512,
    width: 400,
    height: 400,
    ai_detection_score: null,
    ai_detection_engine: null,
    ai_score_updated_at: null,
    ai_score_details: null,
    tags: [],
    exif_data: null,
    notes: '',
    is_deleted: false,
    outputs_count: 0,
    created_at: '2026-01-03T00:00:00Z',
  },
];

const mockResponse: PaginatedResponse<Image> = {
  results: mockImages,
  next: null,
  previous: null,
};

function renderPicker(overrides: Partial<React.ComponentProps<typeof ImagePickerDialog>> = {}) {
  const defaultProps = {
    open: true,
    onClose: vi.fn(),
    onConfirm: vi.fn(),
    excludeImageIds: new Set<string>(),
    ...overrides,
  };
  const result = render(<ImagePickerDialog {...defaultProps} />);
  return { ...result, props: defaultProps };
}

describe('ImagePickerDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.listImages).mockResolvedValue({ data: mockResponse } as never);
  });

  it('renders dialog with title when open', async () => {
    renderPicker({ title: 'Select Images' });
    expect(screen.getByText('Select Images')).toBeInTheDocument();
    await waitFor(() => {
      expect(api.listImages).toHaveBeenCalled();
    });
  });

  it('does not render when closed', () => {
    renderPicker({ open: false });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('fetches and displays images from API', async () => {
    renderPicker();
    await waitFor(() => {
      expect(api.listImages).toHaveBeenCalledWith({});
    });
    await waitFor(() => {
      expect(screen.getByText('photo1.jpg')).toBeInTheDocument();
      expect(screen.getByText('photo2.png')).toBeInTheDocument();
      expect(screen.getByText('photo3.webp')).toBeInTheDocument();
    });
  });

  it('shows a placeholder, not a broken image, for images without a thumbnail', async () => {
    const withoutThumbnails = mockImages.map((image) => ({ ...image, thumbnail_url: null }));
    vi.mocked(api.listImages).mockResolvedValueOnce({
      data: { ...mockResponse, results: withoutThumbnails },
    } as never);
    renderPicker({ excludeImageIds: new Set(['img-1']) });
    expect(await screen.findByRole('img', { name: 'photo2.png' })).toBeInTheDocument();
    // The image already in the batch is greyed out with the same placeholder.
    expect(screen.getByRole('img', { name: 'photo1.jpg' })).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
  });

  it('offers the stored thumbnails at the tiles’ 140 px, excluded images included', async () => {
    const withThumbnails = mockImages.map((image) => ({
      ...image,
      thumbnails: { '96': `${image.id}/96`, '200': `${image.id}/200`, '400': null },
    }));
    vi.mocked(api.listImages).mockResolvedValueOnce({
      data: { ...mockResponse, results: withThumbnails },
    } as never);
    renderPicker({ excludeImageIds: new Set(['img-1']) });
    const selectable = await screen.findByAltText('photo2.png');
    expect(selectable).toHaveAttribute('srcset', 'img-2/96 96w, img-2/200 200w');
    expect(selectable).toHaveAttribute('sizes', '140px');
    const excluded = screen.getByAltText('photo1.jpg');
    expect(excluded).toHaveAttribute('srcset', 'img-1/96 96w, img-1/200 200w');
    expect(excluded).toHaveAttribute('sizes', '140px');
  });

  it('shows search input', async () => {
    renderPicker();
    const searchInput = screen.getByPlaceholderText('Search images by filename...');
    expect(searchInput).toBeInTheDocument();
  });

  it('shows excluded images as greyed out with "Already in batch" label', async () => {
    renderPicker({ excludeImageIds: new Set(['img-1']) });
    await waitFor(() => {
      expect(screen.getByText('Already in batch')).toBeInTheDocument();
    });
  });

  it('toggles image selection on click', async () => {
    renderPicker();
    await waitFor(() => {
      expect(screen.getByText('photo1.jpg')).toBeInTheDocument();
    });

    // Click to select
    const checkbox = screen.getByRole('checkbox', { name: /select photo1.jpg/i });
    fireEvent.click(checkbox);

    expect(screen.getByText('1 image selected')).toBeInTheDocument();

    // Click again to deselect
    fireEvent.click(checkbox);
    expect(screen.getByText('0 images selected')).toBeInTheDocument();
  });

  it('disables Confirm button when no images selected', async () => {
    renderPicker();
    await waitFor(() => {
      expect(screen.getByText('photo1.jpg')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /add to batch/i })).toBeDisabled();
  });

  it('enables Confirm button when images are selected', async () => {
    renderPicker();
    await waitFor(() => {
      expect(screen.getByText('photo1.jpg')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('checkbox', { name: /select photo1.jpg/i }));
    expect(screen.getByRole('button', { name: /add to batch/i })).toBeEnabled();
  });

  it('calls onConfirm with selected image IDs', async () => {
    const { props } = renderPicker();
    await waitFor(() => {
      expect(screen.getByText('photo1.jpg')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('checkbox', { name: /select photo1.jpg/i }));
    fireEvent.click(screen.getByRole('checkbox', { name: /select photo2.png/i }));
    fireEvent.click(screen.getByRole('button', { name: /add to batch/i }));

    expect(props.onConfirm).toHaveBeenCalledWith(expect.arrayContaining(['img-1', 'img-2']));
  });

  it('selects all loaded images via the select-all checkbox', async () => {
    renderPicker();
    await waitFor(() => {
      expect(screen.getByText('photo1.jpg')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('checkbox', { name: /select all images/i }));
    expect(screen.getByText('3 images selected')).toBeInTheDocument();
  });

  it('deselects all when select-all is toggled off', async () => {
    renderPicker();
    await waitFor(() => {
      expect(screen.getByText('photo1.jpg')).toBeInTheDocument();
    });

    const selectAll = screen.getByRole('checkbox', { name: /select all images/i });
    fireEvent.click(selectAll);
    expect(screen.getByText('3 images selected')).toBeInTheDocument();
    fireEvent.click(selectAll);
    expect(screen.getByText('0 images selected')).toBeInTheDocument();
  });

  it('select-all excludes images already in the batch', async () => {
    renderPicker({ excludeImageIds: new Set(['img-1']) });
    await waitFor(() => {
      expect(screen.getByText('photo2.png')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('checkbox', { name: /select all images/i }));
    // img-1 is excluded, so only the 2 selectable images are selected
    expect(screen.getByText('2 images selected')).toBeInTheDocument();
  });

  it('calls onClose when Cancel is clicked', async () => {
    const { props } = renderPicker();
    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it('shows empty state when no images match search', async () => {
    vi.mocked(api.listImages).mockResolvedValue({
      data: { results: [], next: null, previous: null },
    } as never);

    renderPicker();
    await waitFor(() => {
      expect(screen.getByText(/no images/i)).toBeInTheDocument();
    });
  });

  const pageOf = (results: Image[], next: string | null) =>
    ({ data: { results, next, previous: null } }) as never;
  // As the picker receives it: apiClient has turned the API's whole URL into a path.
  const NEXT = '/api/v1/images/?cursor=cD0y';

  it('Load More asks for the next page by its cursor and adds its pictures', async () => {
    vi.mocked(api.listImages)
      .mockResolvedValueOnce(pageOf(mockImages.slice(0, 2), NEXT))
      .mockResolvedValueOnce(pageOf(mockImages.slice(2), null));
    renderPicker();
    fireEvent.click(await screen.findByRole('button', { name: 'Load More' }));

    expect(await screen.findByText('photo3.webp')).toBeInTheDocument();
    expect(screen.getByText('photo1.jpg')).toBeInTheDocument();
    expect(api.listImages).toHaveBeenLastCalledWith({ cursor: 'cD0y' });
    expect(screen.queryByRole('button', { name: 'Load More' })).toBeNull();
  });

  it('drops a next page that arrives after the search has changed', async () => {
    let answer: (value: unknown) => void = () => {};
    vi.mocked(api.listImages)
      .mockResolvedValueOnce(pageOf(mockImages.slice(0, 1), NEXT))
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)) as never)
      .mockResolvedValueOnce(pageOf(mockImages.slice(1, 2), null));
    renderPicker();
    fireEvent.click(await screen.findByRole('button', { name: 'Load More' }));
    fireEvent.change(screen.getByPlaceholderText('Search images by filename...'), {
      target: { value: 'photo2' },
    });
    expect(await screen.findByText('photo2.png')).toBeInTheDocument();

    await act(async () => answer(pageOf(mockImages.slice(2), NEXT)));
    expect(screen.queryByText('photo3.webp')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load More' })).toBeNull();
  });
});
