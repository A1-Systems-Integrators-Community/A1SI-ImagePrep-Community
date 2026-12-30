// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import FolderCard from '../FolderCard';
import type { Folder } from '@/types';

const mockFolder: Folder = {
  id: 'folder-1',
  name: 'Test Folder',
  parent: null,
  image_count: 5,
  subfolder_count: 2,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

describe('FolderCard', () => {
  it('renders folder name and counts', () => {
    render(<FolderCard folder={mockFolder} onClick={vi.fn()} />);
    expect(screen.getByText('Test Folder')).toBeInTheDocument();
    expect(screen.getByText(/5 images/)).toBeInTheDocument();
    expect(screen.getByText(/2 folders/)).toBeInTheDocument();
  });

  it('calls onClick with folder id when clicked', () => {
    const onClick = vi.fn();
    render(<FolderCard folder={mockFolder} onClick={onClick} />);
    fireEvent.click(screen.getByText('Test Folder'));
    expect(onClick).toHaveBeenCalledWith('folder-1');
  });

  it('shows singular "image" for count of 1', () => {
    render(
      <FolderCard
        folder={{ ...mockFolder, image_count: 1, subfolder_count: 0 }}
        onClick={vi.fn()}
      />,
    );
    expect(screen.getByText('1 image')).toBeInTheDocument();
  });

  it('shows singular "folder" for subfolder count of 1', () => {
    render(
      <FolderCard
        folder={{ ...mockFolder, image_count: 0, subfolder_count: 1 }}
        onClick={vi.fn()}
      />,
    );
    expect(screen.getByText(/1 folder/)).toBeInTheDocument();
  });

  it('omits subfolder count when subfolder_count is 0', () => {
    render(
      <FolderCard
        folder={{ ...mockFolder, image_count: 3, subfolder_count: 0 }}
        onClick={vi.fn()}
      />,
    );
    // The combined count line only contains image count, not folder count
    expect(screen.queryByText(/\d+ folder/)).not.toBeInTheDocument();
  });

  it('renders the context menu IconButton when onContextMenu is provided', () => {
    render(<FolderCard folder={mockFolder} onClick={vi.fn()} onContextMenu={vi.fn()} />);
    expect(
      screen.getByRole('button', { name: /actions for folder test folder/i }),
    ).toBeInTheDocument();
  });

  it('does not render the context menu IconButton when onContextMenu is omitted', () => {
    render(<FolderCard folder={mockFolder} onClick={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /actions for folder/i })).not.toBeInTheDocument();
  });

  it('invokes onContextMenu with id when the IconButton is clicked', () => {
    const onContextMenu = vi.fn();
    render(<FolderCard folder={mockFolder} onClick={vi.fn()} onContextMenu={onContextMenu} />);
    fireEvent.click(screen.getByRole('button', { name: /actions for folder/i }));
    expect(onContextMenu).toHaveBeenCalledWith('folder-1', expect.any(HTMLElement));
  });

  it('invokes onContextMenu via right-click (contextmenu event) on card', () => {
    const onContextMenu = vi.fn();
    render(<FolderCard folder={mockFolder} onClick={vi.fn()} onContextMenu={onContextMenu} />);
    fireEvent.contextMenu(screen.getByText('Test Folder'));
    expect(onContextMenu).toHaveBeenCalledWith('folder-1', expect.any(HTMLElement));
  });

  it('shows the selection checkbox when showCheckbox is true', () => {
    render(
      <FolderCard
        folder={mockFolder}
        onClick={vi.fn()}
        showCheckbox
        onToggleSelect={vi.fn()}
        selected={false}
      />,
    );
    expect(screen.getByRole('checkbox')).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).not.toBeChecked();
  });

  it('reflects selected state on the checkbox', () => {
    render(
      <FolderCard
        folder={mockFolder}
        onClick={vi.fn()}
        showCheckbox
        onToggleSelect={vi.fn()}
        selected
      />,
    );
    expect(screen.getByRole('checkbox')).toBeChecked();
  });

  it('invokes onToggleSelect when the checkbox is clicked, not onClick', () => {
    const onToggleSelect = vi.fn();
    const onClick = vi.fn();
    render(
      <FolderCard
        folder={mockFolder}
        onClick={onClick}
        showCheckbox
        onToggleSelect={onToggleSelect}
      />,
    );
    fireEvent.click(screen.getByRole('checkbox'));
    expect(onToggleSelect).toHaveBeenCalledWith('folder-1');
    expect(onClick).not.toHaveBeenCalled();
  });

  // ── List variant ─────────────────────────────────────────────────

  describe('list variant', () => {
    it('renders folder name and counts in list mode', () => {
      render(<FolderCard folder={mockFolder} onClick={vi.fn()} variant="list" />);
      expect(screen.getByText('Test Folder')).toBeInTheDocument();
      expect(screen.getByText(/5 images, 2 folders/)).toBeInTheDocument();
    });

    it('invokes onClick when row is clicked', () => {
      const onClick = vi.fn();
      render(<FolderCard folder={mockFolder} onClick={onClick} variant="list" />);
      fireEvent.click(screen.getByText('Test Folder'));
      expect(onClick).toHaveBeenCalledWith('folder-1');
    });

    it('shows checkbox in list mode when showCheckbox=true', () => {
      render(
        <FolderCard
          folder={mockFolder}
          onClick={vi.fn()}
          variant="list"
          showCheckbox
          onToggleSelect={vi.fn()}
        />,
      );
      expect(screen.getByRole('checkbox')).toBeInTheDocument();
    });

    it('renders context menu button in list mode when onContextMenu provided', () => {
      render(
        <FolderCard folder={mockFolder} onClick={vi.fn()} variant="list" onContextMenu={vi.fn()} />,
      );
      expect(
        screen.getByRole('button', { name: /actions for folder test folder/i }),
      ).toBeInTheDocument();
    });

    it('invokes onContextMenu when the list-mode IconButton is clicked', () => {
      const onContextMenu = vi.fn();
      render(
        <FolderCard
          folder={mockFolder}
          onClick={vi.fn()}
          variant="list"
          onContextMenu={onContextMenu}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /actions for folder/i }));
      expect(onContextMenu).toHaveBeenCalledWith('folder-1', expect.any(HTMLElement));
    });

    it('toggles selection via checkbox in list mode', () => {
      const onToggleSelect = vi.fn();
      const onClick = vi.fn();
      render(
        <FolderCard
          folder={mockFolder}
          onClick={onClick}
          variant="list"
          showCheckbox
          onToggleSelect={onToggleSelect}
        />,
      );
      fireEvent.click(screen.getByRole('checkbox'));
      expect(onToggleSelect).toHaveBeenCalledWith('folder-1');
      expect(onClick).not.toHaveBeenCalled();
    });
  });
});
