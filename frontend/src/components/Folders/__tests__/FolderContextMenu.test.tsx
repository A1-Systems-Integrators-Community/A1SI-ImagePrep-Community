// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import FolderContextMenu from '../FolderContextMenu';

function setup(props: Partial<React.ComponentProps<typeof FolderContextMenu>> = {}) {
  const anchorEl = document.createElement('button');
  document.body.appendChild(anchorEl);
  const handlers = {
    onClose: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn(),
    onDuplicate: vi.fn(),
    onMoveTo: vi.fn(),
    onCopyTo: vi.fn(),
  };
  const utils = render(
    <FolderContextMenu
      anchorEl={anchorEl}
      folderId="f-1"
      onClose={handlers.onClose}
      onRename={handlers.onRename}
      onDelete={handlers.onDelete}
      {...props}
    />,
  );
  return { ...utils, handlers, anchorEl };
}

describe('FolderContextMenu', () => {
  it('renders Rename and Delete menu items by default', () => {
    setup();
    expect(screen.getByRole('menuitem', { name: /rename/i })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: /delete/i })).toBeInTheDocument();
  });

  it('returns null when folderId is null', () => {
    const anchorEl = document.createElement('button');
    document.body.appendChild(anchorEl);
    render(
      <FolderContextMenu
        anchorEl={anchorEl}
        folderId={null}
        onClose={vi.fn()}
        onRename={vi.fn()}
        onDelete={vi.fn()}
      />,
    );
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
  });

  it('omits Duplicate, Copy to, Move to when their callbacks are undefined', () => {
    setup({ onDuplicate: undefined, onCopyTo: undefined, onMoveTo: undefined });
    expect(screen.queryByRole('menuitem', { name: /duplicate/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /copy to/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: /move to/i })).not.toBeInTheDocument();
  });

  it('renders Duplicate when onDuplicate is provided', () => {
    setup({ onDuplicate: vi.fn() });
    expect(screen.getByRole('menuitem', { name: /duplicate/i })).toBeInTheDocument();
  });

  it('renders Copy to Folder when onCopyTo is provided', () => {
    setup({ onCopyTo: vi.fn() });
    expect(screen.getByRole('menuitem', { name: /copy to folder/i })).toBeInTheDocument();
  });

  it('renders Move to Folder when onMoveTo is provided', () => {
    setup({ onMoveTo: vi.fn() });
    expect(screen.getByRole('menuitem', { name: /move to folder/i })).toBeInTheDocument();
  });

  it('invokes onRename with id then onClose when Rename is clicked', () => {
    const { handlers } = setup();
    fireEvent.click(screen.getByRole('menuitem', { name: /rename/i }));
    expect(handlers.onRename).toHaveBeenCalledWith('f-1');
    expect(handlers.onClose).toHaveBeenCalled();
  });

  it('invokes onDelete with id then onClose when Delete is clicked', () => {
    const { handlers } = setup();
    fireEvent.click(screen.getByRole('menuitem', { name: /delete/i }));
    expect(handlers.onDelete).toHaveBeenCalledWith('f-1');
    expect(handlers.onClose).toHaveBeenCalled();
  });

  it('invokes onDuplicate with id then onClose when Duplicate is clicked', () => {
    const onDuplicate = vi.fn();
    const { handlers } = setup({ onDuplicate });
    fireEvent.click(screen.getByRole('menuitem', { name: /duplicate/i }));
    expect(onDuplicate).toHaveBeenCalledWith('f-1');
    expect(handlers.onClose).toHaveBeenCalled();
  });

  it('invokes onCopyTo with id then onClose when Copy to is clicked', () => {
    const onCopyTo = vi.fn();
    const { handlers } = setup({ onCopyTo });
    fireEvent.click(screen.getByRole('menuitem', { name: /copy to/i }));
    expect(onCopyTo).toHaveBeenCalledWith('f-1');
    expect(handlers.onClose).toHaveBeenCalled();
  });

  it('invokes onMoveTo with id then onClose when Move to is clicked', () => {
    const onMoveTo = vi.fn();
    const { handlers } = setup({ onMoveTo });
    fireEvent.click(screen.getByRole('menuitem', { name: /move to/i }));
    expect(onMoveTo).toHaveBeenCalledWith('f-1');
    expect(handlers.onClose).toHaveBeenCalled();
  });
});
