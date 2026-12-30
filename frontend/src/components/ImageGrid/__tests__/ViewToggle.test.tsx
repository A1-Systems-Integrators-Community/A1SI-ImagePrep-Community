// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ViewMode } from '@/store/app';

let mockBatchViewMode: ViewMode = 'grid';
let mockIconSize = 200;
const mockSetBatchViewMode = vi.fn();
const mockSetIconSize = vi.fn();

vi.mock('@/store/app', () => ({
  useAppStore: () => ({
    batchViewMode: mockBatchViewMode,
    setBatchViewMode: mockSetBatchViewMode,
    iconSize: mockIconSize,
    setIconSize: mockSetIconSize,
  }),
}));

import ViewToggle from '../ViewToggle';

describe('ViewToggle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBatchViewMode = 'grid';
    mockIconSize = 200;
  });

  it('renders all three view-mode toggle buttons', () => {
    render(<ViewToggle />);
    // Both the ToggleButton and Tooltip carry the same aria-label, so use role+name
    // (which matches the button element specifically).
    expect(screen.getByRole('button', { name: 'Grid view' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'List view' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Icon view' })).toBeInTheDocument();
  });

  it('does NOT show the icon-size slider when mode is grid', () => {
    mockBatchViewMode = 'grid';
    render(<ViewToggle />);
    expect(screen.queryByLabelText('Icon size')).toBeNull();
  });

  it('does NOT show the icon-size slider when mode is list', () => {
    mockBatchViewMode = 'list';
    render(<ViewToggle />);
    expect(screen.queryByLabelText('Icon size')).toBeNull();
  });

  it('shows the icon-size slider when mode is icon', () => {
    mockBatchViewMode = 'icon';
    render(<ViewToggle />);
    expect(screen.getByLabelText('Icon size')).toBeInTheDocument();
  });

  it('calls setBatchViewMode when a different toggle button is clicked', () => {
    mockBatchViewMode = 'grid';
    render(<ViewToggle />);
    fireEvent.click(screen.getByRole('button', { name: 'List view' }));
    expect(mockSetBatchViewMode).toHaveBeenCalledWith('list');
  });
});
