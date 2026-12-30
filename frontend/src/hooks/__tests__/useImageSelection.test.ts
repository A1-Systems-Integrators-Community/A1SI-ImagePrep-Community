// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

// Mock the images store
const mockSelectImage = vi.fn();
const mockToggleSelection = vi.fn();
const mockSelectAll = vi.fn();
const mockClearSelection = vi.fn();
const mockSelectRange = vi.fn();
let mockSelectedIds = new Set<string>();

vi.mock('@/store/images', () => ({
  useImagesStore: () => ({
    selectedIds: mockSelectedIds,
    selectImage: mockSelectImage,
    toggleSelection: mockToggleSelection,
    selectAll: mockSelectAll,
    clearSelection: mockClearSelection,
    selectRange: mockSelectRange,
  }),
}));

import { useImageSelection } from '../useImageSelection';

function makeMouseEvent(overrides: Partial<React.MouseEvent> = {}): React.MouseEvent {
  return {
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    ...overrides,
  } as React.MouseEvent;
}

describe('useImageSelection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSelectedIds = new Set<string>();
  });

  it('returns selection helpers from the store', () => {
    const { result } = renderHook(() => useImageSelection());
    expect(result.current.selectedIds).toBe(mockSelectedIds);
    expect(typeof result.current.handleSelect).toBe('function');
    expect(typeof result.current.handleCheckboxToggle).toBe('function');
    expect(typeof result.current.selectAll).toBe('function');
    expect(typeof result.current.clearSelection).toBe('function');
    expect(typeof result.current.isSelected).toBe('function');
  });

  it('plain click clears selection and selects single item', () => {
    const { result } = renderHook(() => useImageSelection());

    act(() => {
      result.current.handleSelect('img-1', makeMouseEvent());
    });

    expect(mockClearSelection).toHaveBeenCalled();
    expect(mockSelectImage).toHaveBeenCalledWith('img-1');
  });

  it('ctrl+click toggles selection', () => {
    const { result } = renderHook(() => useImageSelection());

    act(() => {
      result.current.handleSelect('img-1', makeMouseEvent({ ctrlKey: true }));
    });

    expect(mockClearSelection).not.toHaveBeenCalled();
    expect(mockToggleSelection).toHaveBeenCalledWith('img-1');
  });

  it('meta+click (cmd on Mac) toggles selection', () => {
    const { result } = renderHook(() => useImageSelection());

    act(() => {
      result.current.handleSelect('img-2', makeMouseEvent({ metaKey: true }));
    });

    expect(mockToggleSelection).toHaveBeenCalledWith('img-2');
  });

  it('shift+click selects range from last selected', () => {
    const { result } = renderHook(() => useImageSelection());

    // First: plain click to set lastSelectedId
    act(() => {
      result.current.handleSelect('img-1', makeMouseEvent());
    });

    // Then: shift+click to select range
    act(() => {
      result.current.handleSelect('img-5', makeMouseEvent({ shiftKey: true }));
    });

    expect(mockSelectRange).toHaveBeenCalledWith('img-1', 'img-5');
  });

  it('handleCheckboxToggle toggles and updates last selected', () => {
    const { result } = renderHook(() => useImageSelection());

    act(() => {
      result.current.handleCheckboxToggle('img-3');
    });

    expect(mockToggleSelection).toHaveBeenCalledWith('img-3');
  });

  it('isSelected checks the selectedIds set', () => {
    mockSelectedIds = new Set(['img-1', 'img-2']);
    const { result } = renderHook(() => useImageSelection());

    expect(result.current.isSelected('img-1')).toBe(true);
    expect(result.current.isSelected('img-99')).toBe(false);
  });
});
