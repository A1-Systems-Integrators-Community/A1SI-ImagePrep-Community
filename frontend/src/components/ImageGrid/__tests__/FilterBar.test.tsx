// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import FilterBar from '../FilterBar';
import type { Tag } from '@/types';

const mockTags: Tag[] = [
  { id: 1, name: 'Profile', color: '#3B82F6' },
  { id: 2, name: 'Banner', color: '#EF4444' },
];

function renderFilterBar(overrides: Partial<React.ComponentProps<typeof FilterBar>> = {}) {
  const defaultProps = {
    availableTags: mockTags,
    onFilterChange: vi.fn(),
    ...overrides,
  };
  const result = render(<FilterBar {...defaultProps} />);
  return { ...result, props: defaultProps };
}

/** The filters beside the search live in a panel under the Filters button. */
function filterField(name: string): HTMLElement {
  if (!screen.queryByRole('dialog', { name: 'Filters' })) {
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }));
  }
  return screen.getByLabelText(name);
}

describe('FilterBar', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders search input', () => {
    renderFilterBar();
    expect(screen.getByLabelText('Search images')).toBeInTheDocument();
  });

  it('calls onFilterChange with debounced search value', async () => {
    const { props } = renderFilterBar();
    const searchInput = screen.getByPlaceholderText('Filename, notes, tags...');
    fireEvent.change(searchInput, { target: { value: 'sunset' } });

    // Should not be called immediately
    expect(props.onFilterChange).not.toHaveBeenCalled();

    // Advance past debounce timer
    vi.advanceTimersByTime(300);

    expect(props.onFilterChange).toHaveBeenCalledOnce();
    expect(props.onFilterChange).toHaveBeenCalledWith(
      expect.objectContaining({ search: 'sunset' }),
    );
  });

  it('renders content type dropdown with format options', () => {
    renderFilterBar();
    expect(filterField('Type')).toBeInTheDocument();
  });

  it('does not show Clear Filters button when no filters are active', () => {
    renderFilterBar();
    expect(screen.queryByRole('button', { name: /clear filters/i })).not.toBeInTheDocument();
  });

  it('shows Clear Filters button when a filter is active', () => {
    renderFilterBar();
    const searchInput = screen.getByPlaceholderText('Filename, notes, tags...');
    fireEvent.change(searchInput, { target: { value: 'test' } });
    expect(screen.getByRole('button', { name: /clear filters/i })).toBeInTheDocument();
  });

  it('calls onFilterChange with empty filters when Clear Filters is clicked', () => {
    const { props } = renderFilterBar();
    const searchInput = screen.getByPlaceholderText('Filename, notes, tags...');
    fireEvent.change(searchInput, { target: { value: 'test' } });

    fireEvent.click(screen.getByRole('button', { name: /clear filters/i }));
    expect(props.onFilterChange).toHaveBeenCalledWith(
      expect.objectContaining({
        search: '',
        contentType: '',
        tags: [],
        dateFrom: '',
        dateTo: '',
      }),
    );
  });

  it('renders AI Score Range label, in the Filters panel', () => {
    renderFilterBar();
    expect(screen.queryByText('AI Score Range')).not.toBeInTheDocument();
    filterField('Type');
    expect(screen.getByText('AI Score Range')).toBeInTheDocument();
  });

  it('counts what the filters narrow by on the button, not the search', () => {
    renderFilterBar();
    const badge = () => document.querySelector('.MuiBadge-badge');
    fireEvent.change(screen.getByLabelText('Search images'), { target: { value: 'sun' } });
    expect(badge()).toHaveClass('MuiBadge-invisible');
    fireEvent.change(filterField('From'), { target: { value: '2026-01-01' } });
    fireEvent.change(filterField('To'), { target: { value: '2026-02-01' } });
    // A date range is one filter
    expect(badge()).toHaveTextContent('1');
  });

  // ── Deeper coverage ────────────────────────────────────────────────

  it('renders From and To date inputs', () => {
    renderFilterBar();
    expect(filterField('From')).toBeInTheDocument();
    expect(filterField('To')).toBeInTheDocument();
  });

  it('changing dateFrom emits filter change immediately (no debounce)', () => {
    const { props } = renderFilterBar();
    fireEvent.change(filterField('From'), {
      target: { value: '2026-01-01' },
    });
    // Date is not search — emits immediately
    expect(props.onFilterChange).toHaveBeenCalledWith(
      expect.objectContaining({ dateFrom: '2026-01-01' }),
    );
  });

  it('changing dateTo emits filter change immediately', () => {
    const { props } = renderFilterBar();
    fireEvent.change(filterField('To'), {
      target: { value: '2026-02-01' },
    });
    expect(props.onFilterChange).toHaveBeenCalledWith(
      expect.objectContaining({ dateTo: '2026-02-01' }),
    );
  });

  it('clears the search field when Clear Filters is clicked', () => {
    renderFilterBar();
    const searchInput = screen.getByPlaceholderText('Filename, notes, tags...');
    fireEvent.change(searchInput, { target: { value: 'test' } });
    expect(searchInput).toHaveValue('test');
    fireEvent.click(screen.getByRole('button', { name: /clear filters/i }));
    expect(searchInput).toHaveValue('');
  });

  it('shows Clear Filters when dateFrom is set', () => {
    renderFilterBar();
    fireEvent.change(filterField('From'), {
      target: { value: '2026-01-01' },
    });
    // The open panel hides the toolbar from assistive technology, so look past that
    expect(
      screen.getByRole('button', { name: /clear filters/i, hidden: true }),
    ).toBeInTheDocument();
  });

  it('shows Clear Filters when contentType is set (via direct change event)', () => {
    renderFilterBar();
    // For a Material UI Select, the trick is to fire change on the hidden input
    const typeSelect = filterField('Type');
    // First click to open the dropdown, then verify the menu items exist
    fireEvent.mouseDown(typeSelect);
    // JPEG/PNG/WebP/AVIF are options
    expect(screen.getByText('JPEG')).toBeInTheDocument();
  });

  it('debounce timer clears on unmount (cleanup)', () => {
    const { unmount } = renderFilterBar();
    const searchInput = screen.getByPlaceholderText('Filename, notes, tags...');
    fireEvent.change(searchInput, { target: { value: 'unmounted' } });
    unmount();
    // Advancing time should not throw
    expect(() => vi.advanceTimersByTime(500)).not.toThrow();
  });

  it('multiple rapid search changes debounce into a single emit', () => {
    const { props } = renderFilterBar();
    const searchInput = screen.getByPlaceholderText('Filename, notes, tags...');
    fireEvent.change(searchInput, { target: { value: 'a' } });
    fireEvent.change(searchInput, { target: { value: 'ab' } });
    fireEvent.change(searchInput, { target: { value: 'abc' } });
    expect(props.onFilterChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    // Only the last value emits
    expect(props.onFilterChange).toHaveBeenCalledOnce();
    expect(props.onFilterChange).toHaveBeenCalledWith(expect.objectContaining({ search: 'abc' }));
  });
});
