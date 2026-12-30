// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ImageCard from '../ImageCard';
import type { Image } from '@/types';

vi.mock('@/utils/format', () => ({
  formatDimensions: (w: number, h: number) => `${w}x${h}`,
}));

const mockImage: Image = {
  id: 'img-001',
  organization: 1,
  uploaded_by: 1,
  uploaded_by_username: 'testuser',
  folder: null,
  filename: 'sunset.jpg',
  content_type: 'image/jpeg',
  file_url: '/images/sunset.jpg',
  thumbnail_url: '/thumbs/sunset.jpg',
  thumbnails: { '96': null, '200': null, '400': null },
  file_size: 204800,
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
  created_at: '2026-01-15T10:00:00Z',
};

function renderCard(overrides: Partial<React.ComponentProps<typeof ImageCard>> = {}) {
  const defaultProps = {
    image: mockImage,
    isSelected: false,
    onSelect: vi.fn(),
    onCheckboxToggle: vi.fn(),
    onClick: vi.fn(),
    ...overrides,
  };
  const result = render(<ImageCard {...defaultProps} />);
  return { ...result, props: defaultProps };
}

describe('ImageCard', () => {
  it('renders image thumbnail with filename', () => {
    renderCard();
    expect(screen.getByAltText('sunset.jpg')).toBeInTheDocument();
    expect(screen.getByText('sunset.jpg')).toBeInTheDocument();
  });

  it('reports a thumbnail that fails to load', () => {
    const onThumbnailError = vi.fn();
    renderCard({ onThumbnailError });
    fireEvent.error(screen.getByAltText('sunset.jpg'));
    expect(onThumbnailError).toHaveBeenCalledTimes(1);
  });

  it('renders dimensions chip', () => {
    renderCard();
    expect(screen.getByText('1920x1080')).toBeInTheDocument();
  });

  it('calls onSelect when card is clicked', () => {
    const { props } = renderCard();
    fireEvent.click(screen.getByText('sunset.jpg'));
    expect(props.onSelect).toHaveBeenCalledWith('img-001', expect.any(Object));
  });

  it('calls onClick when card is double-clicked', () => {
    const { props } = renderCard();
    fireEvent.doubleClick(screen.getByText('sunset.jpg'));
    expect(props.onClick).toHaveBeenCalledWith('img-001');
  });

  it('shows selection checkbox with correct aria-label', () => {
    renderCard({ isSelected: true });
    const checkbox = screen.getByRole('checkbox', { name: 'Select sunset.jpg' });
    expect(checkbox).toBeInTheDocument();
    expect(checkbox).toBeChecked();
  });

  it('shows unchecked checkbox when not selected', () => {
    renderCard({ isSelected: false });
    const checkbox = screen.getByRole('checkbox', { name: 'Select sunset.jpg' });
    expect(checkbox).not.toBeChecked();
  });

  it('shows context menu button when onContextMenu is provided', () => {
    renderCard({ onContextMenu: vi.fn() });
    expect(screen.getByRole('button', { name: `Actions for sunset.jpg` })).toBeInTheDocument();
  });

  it('does not show context menu button when onContextMenu is not provided', () => {
    renderCard();
    expect(
      screen.queryByRole('button', { name: `Actions for sunset.jpg` }),
    ).not.toBeInTheDocument();
  });

  it('calls onContextMenu when menu button is clicked', () => {
    const onContextMenu = vi.fn();
    renderCard({ onContextMenu });
    fireEvent.click(screen.getByRole('button', { name: `Actions for sunset.jpg` }));
    expect(onContextMenu).toHaveBeenCalledWith('img-001', expect.any(HTMLElement));
  });

  it('shows a placeholder, not a broken image, when there is no thumbnail', () => {
    const onThumbnailError = vi.fn();
    const { container } = renderCard({
      image: { ...mockImage, thumbnail_url: null },
      onThumbnailError,
    });
    expect(screen.getByRole('img', { name: 'sunset.jpg' })).toBeInTheDocument();
    // Nothing loads, so nothing can fail and ask for fresh links.
    expect(container.querySelector('img')).toBeNull();
    expect(onThumbnailError).not.toHaveBeenCalled();
  });

  // The thumbnails: the browser picks the smallest one sharp at the card's width.
  it('offers the stored thumbnails as a srcset sized to the card', () => {
    renderCard({
      size: 150,
      image: {
        ...mockImage,
        thumbnail_url: 'https://api/t/400',
        thumbnails: {
          '96': 'https://api/t/96',
          '200': 'https://api/t/200',
          '400': 'https://api/t/400',
        },
      },
    });
    const img = screen.getByAltText('sunset.jpg');
    expect(img).toHaveAttribute('src', 'https://api/t/400');
    expect(img).toHaveAttribute(
      'srcset',
      'https://api/t/96 96w, https://api/t/200 200w, https://api/t/400 400w',
    );
    expect(img).toHaveAttribute('sizes', '150px');
  });

  it('has no srcset before any thumbnail exists (the image shows its original)', () => {
    renderCard({ image: { ...mockImage, thumbnail_url: 'https://api/original' } });
    const img = screen.getByAltText('sunset.jpg');
    expect(img).toHaveAttribute('src', 'https://api/original');
    expect(img).not.toHaveAttribute('srcset');
  });
});
