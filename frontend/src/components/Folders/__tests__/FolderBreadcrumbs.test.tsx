// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import FolderBreadcrumbs from '../FolderBreadcrumbs';
import type { Folder } from '@/types';

const mockBreadcrumb: Folder[] = [
  {
    id: 'f1',
    name: 'Photos',
    parent: null,
    image_count: 0,
    subfolder_count: 0,
    created_at: '',
    updated_at: '',
  },
  {
    id: 'f2',
    name: 'Vacation',
    parent: 'f1',
    image_count: 0,
    subfolder_count: 0,
    created_at: '',
    updated_at: '',
  },
];

describe('FolderBreadcrumbs', () => {
  it('renders root as plain text when at root', () => {
    render(<FolderBreadcrumbs breadcrumb={[]} currentFolderId={null} onNavigate={vi.fn()} />);
    expect(screen.getByText('Images')).toBeInTheDocument();
  });

  it('renders root as clickable link when in a folder', () => {
    const onNavigate = vi.fn();
    render(
      <FolderBreadcrumbs
        breadcrumb={mockBreadcrumb}
        currentFolderId="f2"
        onNavigate={onNavigate}
      />,
    );
    fireEvent.click(screen.getByText('Images'));
    expect(onNavigate).toHaveBeenCalledWith(null);
  });

  it('renders breadcrumb chain with last item as plain text', () => {
    render(
      <FolderBreadcrumbs breadcrumb={mockBreadcrumb} currentFolderId="f2" onNavigate={vi.fn()} />,
    );
    expect(screen.getByText('Photos')).toBeInTheDocument();
    expect(screen.getByText('Vacation')).toBeInTheDocument();
  });

  it('navigates to intermediate folder on click', () => {
    const onNavigate = vi.fn();
    render(
      <FolderBreadcrumbs
        breadcrumb={mockBreadcrumb}
        currentFolderId="f2"
        onNavigate={onNavigate}
      />,
    );
    fireEvent.click(screen.getByText('Photos'));
    expect(onNavigate).toHaveBeenCalledWith('f1');
  });
});
