// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ImageContextMenu from '../ImageContextMenu';

function renderMenu(overrides: Partial<React.ComponentProps<typeof ImageContextMenu>> = {}) {
  const anchorEl = document.createElement('div');
  document.body.appendChild(anchorEl);

  const defaultProps = {
    anchorEl,
    imageId: 'img-1',
    onClose: vi.fn(),
    onView: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn(),
    ...overrides,
  };
  const result = render(<ImageContextMenu {...defaultProps} />);
  return { ...result, props: defaultProps };
}

describe('ImageContextMenu', () => {
  it('renders all three menu items', () => {
    renderMenu();
    expect(screen.getByText('View')).toBeInTheDocument();
    expect(screen.getByText('Rename')).toBeInTheDocument();
    expect(screen.getByText('Delete')).toBeInTheDocument();
  });

  it('does not render when imageId is null', () => {
    renderMenu({ imageId: null });
    expect(screen.queryByText('View')).not.toBeInTheDocument();
  });

  it('calls onView and onClose when View is clicked', () => {
    const { props } = renderMenu();
    fireEvent.click(screen.getByText('View'));
    expect(props.onView).toHaveBeenCalledWith('img-1');
    expect(props.onClose).toHaveBeenCalled();
  });

  it('calls onRename and onClose when Rename is clicked', () => {
    const { props } = renderMenu();
    fireEvent.click(screen.getByText('Rename'));
    expect(props.onRename).toHaveBeenCalledWith('img-1');
    expect(props.onClose).toHaveBeenCalled();
  });

  it('calls onDelete and onClose when Delete is clicked', () => {
    const { props } = renderMenu();
    fireEvent.click(screen.getByText('Delete'));
    expect(props.onDelete).toHaveBeenCalledWith('img-1');
    expect(props.onClose).toHaveBeenCalled();
  });
});
