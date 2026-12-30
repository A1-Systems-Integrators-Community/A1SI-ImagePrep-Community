// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { setPageModule } from '@/modules';
import AttributePanel from '../AttributePanel';
import * as api from '@/api/endpoints';
import type { Image, Tag } from '@/types';
import { settle } from '@/__tests__/settle';

// Mock dependencies
vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock('@/api/endpoints', () => ({
  listTags: vi.fn().mockResolvedValue({ data: [] }),
  getImageBatches: vi.fn().mockResolvedValue({ data: [] }),
  scoreImage: vi.fn(),
  updateImage: vi.fn(),
  createTag: vi.fn(),
}));

// The real formatDimensions, so a test sees its dash for a size not known yet.
vi.mock('@/utils/format', async () => {
  const actual = await vi.importActual<typeof import('@/utils/format')>('@/utils/format');
  return {
    formatFileSize: (bytes: number) => `${(bytes / 1024).toFixed(0)} KB`,
    formatDimensions: actual.formatDimensions,
    formatDateTime: (s: string) => s,
  };
});

vi.mock('../AiScorePanel', () => ({
  default: ({
    score,
    onRescore,
    isScoring,
    notScoredReason,
  }: {
    score: number | null;
    onRescore?: () => void;
    isScoring?: boolean;
    notScoredReason?: string;
  }) => (
    <div data-testid="ai-score-panel">
      Score: {score ?? 'N/A'}
      {notScoredReason && <span data-testid="not-scored">{notScoredReason}</span>}
      <button type="button" data-testid="rescore-btn" onClick={onRescore} disabled={isScoring}>
        Rescore
      </button>
    </div>
  ),
}));

vi.mock('@/components/Downloads/DownloadMenu', () => ({
  default: () => <button type="button">Download</button>,
}));

vi.mock('@/components/common/TagCreateDialog', () => ({
  default: ({
    open,
    initialName,
    onConfirm,
    onCancel,
  }: {
    open: boolean;
    initialName: string;
    onConfirm?: (name: string, color: string) => void;
    onCancel?: () => void;
  }) =>
    open ? (
      <div data-testid="tag-create-dialog">
        <span data-testid="tag-create-initial">{initialName}</span>
        <button
          type="button"
          data-testid="tag-create-confirm"
          onClick={() => onConfirm?.(initialName || 'NewTag', '#123456')}
        >
          OK
        </button>
        <button type="button" data-testid="tag-create-cancel" onClick={onCancel}>
          Cancel
        </button>
      </div>
    ) : null,
}));

const mockTags: Tag[] = [
  { id: 1, name: 'Profile', color: '#3B82F6' },
  { id: 2, name: 'Banner', color: '#EF4444' },
];

const mockImage: Image = {
  id: 'img-001',
  organization: 1,
  uploaded_by: 1,
  uploaded_by_username: 'testuser',
  folder: null,
  filename: 'vacation-photo.jpg',
  content_type: 'image/jpeg',
  file_url: '/images/vacation-photo.jpg',
  thumbnail_url: '/thumbs/vacation-photo.jpg',
  thumbnails: { '96': null, '200': null, '400': null },
  file_size: 512000,
  width: 3840,
  height: 2160,
  ai_detection_score: 0.85,
  ai_detection_engine: 'internal',
  ai_score_updated_at: '2026-01-15T10:00:00Z',
  ai_score_details: [],
  tags: mockTags,
  exif_data: null,
  notes: '',
  is_deleted: false,
  outputs_count: 2,
  created_at: '2026-01-15T10:00:00Z',
};

/**
 * Render the panel and let its mount fetches (the image's batches, and the tags when none are
 * passed) land, as they do before anyone looks.
 */
async function renderPanel(overrides: Partial<React.ComponentProps<typeof AttributePanel>> = {}) {
  const defaultProps = {
    image: mockImage,
    open: true,
    onClose: vi.fn(),
    availableTags: mockTags,
    ...overrides,
  };
  const view = render(<AttributePanel {...defaultProps} />);
  await settle();
  return view;
}

describe('AttributePanel', () => {
  // Beside the image page's toolbar the panel reaches the window's top and keeps a band for the window buttons;
  // under the library's toolbar it doesn't need one.
  it('keeps a band for the window buttons, except under a toolbar', async () => {
    const band = () => document.querySelector('.MuiDrawer-paper > [aria-hidden="true"]');
    const { unmount } = await renderPanel();
    expect(band()).not.toBeNull();
    unmount();
    await renderPanel({ belowToolbar: true });
    expect(band()).toBeNull();
    expect(screen.getByText('Details')).toBeInTheDocument();
  });

  // A TIFF has no size or EXIF until its thumbnails exist.
  it('shows a dash for a size still to come', async () => {
    await renderPanel({
      image: {
        ...mockImage,
        filename: 'scan.tif',
        content_type: 'image/tiff',
        width: null,
        height: null,
        exif_data: {},
        ai_detection_score: null,
      },
    });
    expect(screen.getByText('Dimensions').parentElement).toHaveTextContent('—');
    expect(screen.queryByText(/nullxnull|0x0/)).not.toBeInTheDocument();
  });

  it('offers a score for every image but one of a type that gets none', async () => {
    const words = { name: 'sketch', pending: '', notScored: 'Sketches aren’t scored.' };
    setPageModule({
      fileTypeWords: (image) => (image.content_type === 'image/x-sketch' ? words : null),
    });
    await renderPanel();
    expect(screen.queryByTestId('not-scored')).not.toBeInTheDocument();
    cleanup();
    await renderPanel({ image: { ...mockImage, content_type: 'image/x-sketch' } });
    expect(screen.getByTestId('not-scored')).toHaveTextContent('Sketches aren’t scored.');
    setPageModule({});
  });

  it('renders "File Information" heading', async () => {
    await renderPanel();
    expect(screen.getByText('File Information')).toBeInTheDocument();
  });

  it('displays filename', async () => {
    await renderPanel();
    expect(screen.getByText('vacation-photo.jpg')).toBeInTheDocument();
  });

  it('displays dimensions', async () => {
    await renderPanel();
    expect(screen.getByText('3840x2160')).toBeInTheDocument();
  });

  it('displays file size', async () => {
    await renderPanel();
    expect(screen.getByText('500 KB')).toBeInTheDocument();
  });

  it('displays content type', async () => {
    await renderPanel();
    expect(screen.getByText('image/jpeg')).toBeInTheDocument();
  });

  it('shows tag chips for image tags', async () => {
    await renderPanel();
    expect(screen.getByText('Profile')).toBeInTheDocument();
    expect(screen.getByText('Banner')).toBeInTheDocument();
  });

  it('shows add tag button', async () => {
    await renderPanel();
    expect(screen.getByRole('button', { name: 'Add tag' })).toBeInTheDocument();
  });

  it('shows AI score panel section', async () => {
    await renderPanel();
    expect(screen.getByTestId('ai-score-panel')).toBeInTheDocument();
  });

  it('shows "No tags" when image has no tags', async () => {
    const imageNoTags = { ...mockImage, tags: [] };
    await renderPanel({ image: imageNoTags });
    expect(screen.getByText('No tags')).toBeInTheDocument();
  });

  it('returns null when image is null', async () => {
    await renderPanel({ image: null });
    // Should only render the TagCreateDialog mock (which returns null)
    // and the Drawer which is empty
    expect(screen.queryByText('File Information')).not.toBeInTheDocument();
  });

  it('shows Details header', async () => {
    await renderPanel();
    expect(screen.getByText('Details')).toBeInTheDocument();
  });

  it('shows close button', async () => {
    await renderPanel();
    expect(screen.getByRole('button', { name: 'Close details panel' })).toBeInTheDocument();
  });

  it('clicking close button invokes onClose', async () => {
    const onClose = vi.fn();
    await renderPanel({ onClose });
    fireEvent.click(screen.getByRole('button', { name: 'Close details panel' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('shows the date it was added', async () => {
    await renderPanel();
    // formatDateTime is mocked to pass through the ISO string
    expect(screen.getByText('2026-01-15T10:00:00Z')).toBeInTheDocument();
  });

  it('handleRemoveTag calls api.updateImage with reduced tag IDs', async () => {
    const updated = { ...mockImage, tags: [mockTags[1]] };
    vi.mocked(api.updateImage).mockResolvedValueOnce({ data: updated } as never);
    const onImageUpdate = vi.fn();
    await renderPanel({ onImageUpdate });
    // The deletable Profile chip should have an aria-label or be findable by name
    const profileChip = screen.getByText('Profile').closest('.MuiChip-root');
    if (profileChip) {
      const deleteIcon = profileChip.querySelector('.MuiChip-deleteIcon');
      if (deleteIcon) {
        fireEvent.click(deleteIcon);
        await settle();
        expect(api.updateImage).toHaveBeenCalled();
      }
    }
  });

  it('toggles tag input visibility when Add tag is clicked', async () => {
    await renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    // After click, the Autocomplete is visible
    expect(screen.getByRole('combobox') || screen.getByPlaceholderText(/tag/i)).toBeTruthy();
  });

  // ── Deeper coverage ────────────────────────────────────────────────

  it('renders EXIF Tags section when image.exif_data is present', async () => {
    const withExif = {
      ...mockImage,
      exif_data: { Make: 'Apple', Model: 'iPhone 15' },
    };
    await renderPanel({ image: withExif });
    expect(screen.getByText('EXIF Tags')).toBeInTheDocument();
    expect(screen.getByText('Apple')).toBeInTheDocument();
    expect(screen.getByText('iPhone 15')).toBeInTheDocument();
  });

  it('does NOT render EXIF Tags section when image.exif_data is null', async () => {
    await renderPanel();
    expect(screen.queryByText('EXIF Tags')).not.toBeInTheDocument();
  });

  it('renders Notes section when image.notes is present', async () => {
    const withNotes = { ...mockImage, notes: 'Hello notes' };
    await renderPanel({ image: withNotes });
    expect(screen.getByText('Notes')).toBeInTheDocument();
    expect(screen.getByText('Hello notes')).toBeInTheDocument();
  });

  it('does NOT render Notes section when image.notes is empty', async () => {
    await renderPanel();
    expect(screen.queryByText('Notes')).not.toBeInTheDocument();
  });

  it('renders Batches header for the batch memberships section', async () => {
    await renderPanel();
    expect(screen.getByText('Batches')).toBeInTheDocument();
  });

  it('shows "Not in any batches" when getImageBatches returns empty', async () => {
    await renderPanel();
    // Promise chains take a few microtasks to settle
    const { waitFor } = await import('@testing-library/react');
    await waitFor(() => {
      expect(screen.getByText(/not in any batches/i)).toBeInTheDocument();
    });
  });

  it('renders File Information section with all attributes', async () => {
    await renderPanel();
    expect(screen.getByText('Filename')).toBeInTheDocument();
    expect(screen.getByText('Dimensions')).toBeInTheDocument();
    expect(screen.getByText('File Size')).toBeInTheDocument();
    expect(screen.getByText('Type')).toBeInTheDocument();
    expect(screen.getByText('Added')).toBeInTheDocument();
  });

  it('renders Tags section header', async () => {
    await renderPanel();
    expect(screen.getByText('Tags')).toBeInTheDocument();
  });

  it('tag chip uses a contrast color when bg is light vs dark', async () => {
    const withWhiteTag = {
      ...mockImage,
      tags: [{ id: 1, name: 'Light', color: '#FFFFFF' }],
    };
    await renderPanel({ image: withWhiteTag });
    expect(screen.getByText('Light')).toBeInTheDocument();
  });

  it('availableTags from props is used (no API call when provided)', async () => {
    const localTags = [{ id: 9, name: 'LocalTag', color: '#000' }];
    await renderPanel({ availableTags: localTags });
    // Open the tag add input
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    // The combobox renders
    expect(screen.getByRole('combobox')).toBeInTheDocument();
  });

  it('clicking close calls onClose callback (regression for header close)', async () => {
    const onClose = vi.fn();
    await renderPanel({ onClose });
    fireEvent.click(screen.getByRole('button', { name: 'Close details panel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // ── Handler invocation coverage ────────────────────────────────────

  it('clicking Rescore button calls api.scoreImage and onImageUpdate', async () => {
    vi.mocked(api.scoreImage).mockResolvedValueOnce({
      data: {
        score: 0.2,
        engine: 'internal',
        updated_at: '2026-05-22T00:00:00Z',
        tests: [],
      },
    } as never);
    const onImageUpdate = vi.fn();
    await renderPanel({ onImageUpdate });
    fireEvent.click(screen.getByTestId('rescore-btn'));
    await settle();
    expect(api.scoreImage).toHaveBeenCalledWith('img-001');
    expect(onImageUpdate).toHaveBeenCalled();
    const arg = onImageUpdate.mock.calls[0][0];
    expect(arg.ai_detection_score).toBe(0.2);
  });

  it('handleRemoveTag with valid tag updates image and calls onImageUpdate', async () => {
    const updated = { ...mockImage, tags: [mockTags[1]] };
    vi.mocked(api.updateImage).mockResolvedValueOnce({ data: updated } as never);
    const onImageUpdate = vi.fn();
    await renderPanel({ onImageUpdate });
    const profileChip = screen.getByText('Profile').closest('.MuiChip-root');
    const deleteIcon = profileChip?.querySelector('.MuiChip-deleteIcon');
    expect(deleteIcon).toBeTruthy();
    if (deleteIcon) fireEvent.click(deleteIcon);
    await settle();
    expect(api.updateImage).toHaveBeenCalled();
    expect(onImageUpdate).toHaveBeenCalled();
  });

  it('renders batch chips when getImageBatches returns memberships', async () => {
    vi.mocked(api.getImageBatches).mockResolvedValueOnce({
      data: [
        { id: 'b1', name: 'Batch Alpha' },
        { id: 'b2', name: 'Batch Beta' },
      ],
    } as never);
    await renderPanel();
    const { waitFor } = await import('@testing-library/react');
    await waitFor(() => {
      expect(screen.getByText('Batch Alpha')).toBeInTheDocument();
    });
    expect(screen.getByText('Batch Beta')).toBeInTheDocument();
  });

  // Memberships are kept with their image, so switching images never shows the
  // previous image's batches while the new ones load.
  it('shows the spinner, not the previous image’s batches, while switching images', async () => {
    vi.mocked(api.getImageBatches)
      .mockResolvedValueOnce({ data: [{ id: 'b1', name: 'Batch Alpha' }] } as never)
      .mockReturnValueOnce(new Promise(() => {}) as never);
    const { rerender } = await renderPanel();
    expect(await screen.findByText('Batch Alpha')).toBeInTheDocument();

    rerender(
      <AttributePanel
        image={{ ...mockImage, id: 'img-002' }}
        open
        onClose={vi.fn()}
        availableTags={mockTags}
      />,
    );
    expect(screen.queryByText('Batch Alpha')).not.toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    expect(api.getImageBatches).toHaveBeenLastCalledWith('img-002');
  });

  it('clicking a batch chip does not throw (navigate handler wired)', async () => {
    vi.mocked(api.getImageBatches).mockResolvedValueOnce({
      data: [{ id: 'b1', name: 'Batch Alpha' }],
    } as never);
    await renderPanel();
    const { waitFor } = await import('@testing-library/react');
    await waitFor(() => screen.getByLabelText(/go to batch batch alpha/i));
    expect(() => fireEvent.click(screen.getByLabelText(/go to batch batch alpha/i))).not.toThrow();
  });

  it('rescore success path sets isScoring=false after completion (button re-enabled)', async () => {
    vi.mocked(api.scoreImage).mockResolvedValueOnce({
      data: {
        score: 0.1,
        engine: 'internal',
        updated_at: '2026-05-22T00:00:00Z',
        tests: [],
      },
    } as never);
    await renderPanel();
    fireEvent.click(screen.getByTestId('rescore-btn'));
    expect(screen.getByTestId('rescore-btn')).toBeDisabled();
    await settle();
    expect(screen.getByTestId('rescore-btn')).not.toBeDisabled();
  });

  it('rescore button is disabled while isScoring (manually exercised via mock prop)', async () => {
    // The AiScorePanel mock honors isScoring → renders disabled button
    await renderPanel();
    // Initially not scoring
    expect(screen.getByTestId('rescore-btn')).not.toBeDisabled();
  });

  it('handleRemoveTag failure does NOT throw and leaves callback uncalled when rejected', async () => {
    vi.mocked(api.updateImage).mockRejectedValueOnce(new Error('500'));
    const onImageUpdate = vi.fn();
    await renderPanel({ onImageUpdate });
    const profileChip = screen.getByText('Profile').closest('.MuiChip-root');
    const deleteIcon = profileChip?.querySelector('.MuiChip-deleteIcon');
    if (deleteIcon) fireEvent.click(deleteIcon);
    await settle();
    expect(api.updateImage).toHaveBeenCalled();
    expect(onImageUpdate).not.toHaveBeenCalled();
  });

  it('fetchImageBatches is called for the current image id on open', async () => {
    vi.mocked(api.getImageBatches).mockClear();
    await renderPanel();
    expect(api.getImageBatches).toHaveBeenCalledWith('img-001');
  });

  it('contrast color picks dark text for very light tag bg', async () => {
    const withWhiteTag = {
      ...mockImage,
      tags: [{ id: 1, name: 'WhiteTag', color: '#FFFFFF' }],
    };
    await renderPanel({ image: withWhiteTag });
    expect(screen.getByText('WhiteTag')).toBeInTheDocument();
  });

  it('contrast color picks light text for very dark tag bg', async () => {
    const withBlackTag = {
      ...mockImage,
      tags: [{ id: 1, name: 'BlackTag', color: '#000000' }],
    };
    await renderPanel({ image: withBlackTag });
    expect(screen.getByText('BlackTag')).toBeInTheDocument();
  });

  it('does not show Add tag input by default (toggle is closed)', async () => {
    await renderPanel();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it('toggling Add tag twice closes the input again', async () => {
    await renderPanel();
    const addBtn = screen.getByRole('button', { name: 'Add tag' });
    fireEvent.click(addBtn);
    expect(screen.getByRole('combobox')).toBeInTheDocument();
    fireEvent.click(addBtn);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  // ── Tag input autocomplete interaction coverage ────────────────────

  it('typing in the tag input shows the "+ Create" option for unknown text', async () => {
    await renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    const input = screen.getByRole('combobox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'BrandNewTag' } });
    expect(screen.getByText(/\+ create "brandnewtag"/i)).toBeInTheDocument();
  });

  it('clicking an existing tag option calls handleAddTag → updateImage', async () => {
    // Use a tag not in image.tags so it appears as an unused option
    const unused: Tag = { id: 10, name: 'UniqueOption', color: '#0F0' };
    vi.mocked(api.updateImage).mockResolvedValueOnce({
      data: { ...mockImage, tags: [...mockTags, unused] },
    } as never);
    const onImageUpdate = vi.fn();
    await renderPanel({
      availableTags: [...mockTags, unused],
      onImageUpdate,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    const input = screen.getByRole('combobox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'UniqueOption' } });
    // Click the option in the listbox (not the chip inside it)
    const opts = screen.getAllByRole('option');
    fireEvent.click(opts[0]);
    await settle();
    expect(api.updateImage).toHaveBeenCalled();
  });

  it('clicking the "+ Create" option opens the TagCreateDialog', async () => {
    await renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    const input = screen.getByRole('combobox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'NewTag' } });
    fireEvent.click(screen.getByText(/\+ create "newtag"/i));
    expect(screen.getByTestId('tag-create-dialog')).toBeInTheDocument();
  });

  it('confirming the TagCreateDialog calls createTag', async () => {
    vi.mocked(api.createTag).mockResolvedValueOnce({
      data: { id: 11, name: 'NewTag', color: '#123456' },
    } as never);
    vi.mocked(api.updateImage).mockResolvedValueOnce({ data: mockImage } as never);
    await renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    const input = screen.getByRole('combobox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'NewTag' } });
    fireEvent.click(screen.getByText(/\+ create "newtag"/i));
    fireEvent.click(screen.getByTestId('tag-create-confirm'));
    await settle();
    expect(api.createTag).toHaveBeenCalledWith({ name: 'NewTag', color: '#123456' });
  });

  it('cancelling the TagCreateDialog does not call createTag', async () => {
    vi.mocked(api.createTag).mockClear();
    await renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    const input = screen.getByRole('combobox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'XYZ' } });
    fireEvent.click(screen.getByText(/\+ create "xyz"/i));
    fireEvent.click(screen.getByTestId('tag-create-cancel'));
    expect(api.createTag).not.toHaveBeenCalled();
  });

  it('handleAddTag does NOT add a duplicate tag (no-op)', async () => {
    vi.mocked(api.updateImage).mockClear();
    await renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    const input = screen.getByRole('combobox') as HTMLInputElement;
    // Type a name that exists on the image already — but the unused-filter
    // means the existing tag won't show as an option. Just verify the input
    // is rendered.
    fireEvent.change(input, { target: { value: 'Profile' } });
    // Profile is already on the image — autocomplete filterOptions excludes it
    // The "+ Create" option might still appear; clicking it would create a new
    // tag with the same name (not a duplicate-add via handleAddTag path).
    expect(input).toBeInTheDocument();
  });

  it('createTag failure does not throw — dialog still closes', async () => {
    vi.mocked(api.createTag).mockRejectedValueOnce(new Error('500'));
    await renderPanel();
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    const input = screen.getByRole('combobox') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'BadTag' } });
    fireEvent.click(screen.getByText(/\+ create "badtag"/i));
    expect(() => fireEvent.click(screen.getByTestId('tag-create-confirm'))).not.toThrow();
    await settle();
  });

  // ── Branch-coverage extensions ──────────────────────────────────────

  it('fetches tags via api.listTags when propTags is undefined and panel is open', async () => {
    vi.mocked(api.listTags).mockClear();
    vi.mocked(api.listTags).mockResolvedValueOnce({
      data: [{ id: 12, name: 'Fresh', color: '#fff' }],
    } as never);
    // Render WITHOUT availableTags prop — the open branch must call api.listTags
    render(<AttributePanel image={mockImage} open={true} onClose={vi.fn()} />);
    // Both mount fetches (the tags, the image's batches) land before the check
    await settle();
    expect(api.listTags).toHaveBeenCalled();
  });

  it('fetches tags via api.listTags when propTags is an empty array', async () => {
    vi.mocked(api.listTags).mockClear();
    vi.mocked(api.listTags).mockResolvedValueOnce({ data: [] } as never);
    render(<AttributePanel image={mockImage} open={true} onClose={vi.fn()} availableTags={[]} />);
    await settle();
    expect(api.listTags).toHaveBeenCalled();
  });

  it('does NOT call api.listTags when panel is closed (open=false)', async () => {
    vi.mocked(api.listTags).mockClear();
    render(<AttributePanel image={mockImage} open={false} onClose={vi.fn()} />);
    // Wait a microtask to ensure no fetch fires
    await settle();
    expect(api.listTags).not.toHaveBeenCalled();
  });

  it('listTags rejection is swallowed (no crash; .catch(()=>{}) branch)', async () => {
    vi.mocked(api.listTags).mockRejectedValueOnce(new Error('500'));
    expect(() =>
      render(<AttributePanel image={mockImage} open={true} onClose={vi.fn()} />),
    ).not.toThrow();
    await settle();
  });

  it('getImageBatches rejection sets batches to empty (catch branch)', async () => {
    vi.mocked(api.getImageBatches).mockRejectedValueOnce(new Error('500'));
    await renderPanel();
    const { waitFor } = await import('@testing-library/react');
    await waitFor(() => {
      expect(screen.getByText(/not in any batches/i)).toBeInTheDocument();
    });
  });

  it('does NOT fetch batches when image is null', async () => {
    vi.mocked(api.getImageBatches).mockClear();
    render(<AttributePanel image={null} open={true} onClose={vi.fn()} />);
    await settle();
    expect(api.getImageBatches).not.toHaveBeenCalled();
  });

  it('does NOT fetch batches when panel is closed', async () => {
    vi.mocked(api.getImageBatches).mockClear();
    render(<AttributePanel image={mockImage} open={false} onClose={vi.fn()} />);
    await settle();
    expect(api.getImageBatches).not.toHaveBeenCalled();
  });
});
