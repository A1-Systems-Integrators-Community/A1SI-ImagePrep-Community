// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { useCallback, useEffect, useRef, useState } from 'react';

interface UseVirtualGridOptions {
  /** Total number of items */
  totalItems: number;
  /** Number of columns in the grid */
  columns: number;
  /** Height of each row in pixels */
  rowHeight: number;
  /** Number of extra rows to render above/below the viewport */
  overscan?: number;
}

interface VirtualGridResult {
  /** Container ref to attach to the scrollable element */
  containerRef: React.RefObject<HTMLDivElement | null>;
  /** The range of visible item indices to render */
  visibleRange: { start: number; end: number };
  /** Total height of the virtual content area */
  totalHeight: number;
  /** Offset from top for the first visible row */
  offsetTop: number;
  /** Sets the callback run when the end comes near, to load more items */
  setOnEndReached: (callback: (() => void) | null) => void;
}

/**
 * IntersectionObserver-based virtualization for image grids.
 * Only renders rows within a configurable buffer zone around the viewport.
 */
export function useVirtualGrid({
  totalItems,
  columns,
  rowHeight,
  overscan = 3,
}: UseVirtualGridOptions): VirtualGridResult {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onEndReachedRef = useRef<(() => void) | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  const [visibleRange, setVisibleRange] = useState({ start: 0, end: 0 });

  const totalRows = Math.ceil(totalItems / columns);
  const totalHeight = totalRows * rowHeight;

  const recalculate = useCallback(() => {
    const container = containerRef.current;
    if (!container) return;

    const scrollTop = container.scrollTop;
    const viewportHeight = container.clientHeight;

    const firstVisibleRow = Math.floor(scrollTop / rowHeight);
    const lastVisibleRow = Math.ceil((scrollTop + viewportHeight) / rowHeight);

    const startRow = Math.max(0, firstVisibleRow - overscan);
    const endRow = Math.min(totalRows, lastVisibleRow + overscan);

    const start = startRow * columns;
    const end = Math.min(endRow * columns, totalItems);

    setVisibleRange({ start, end });
  }, [columns, rowHeight, overscan, totalRows, totalItems]);

  // Recalculate on scroll
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    recalculate();

    const handleScroll = () => {
      requestAnimationFrame(recalculate);
    };

    container.addEventListener('scroll', handleScroll, { passive: true });
    return () => container.removeEventListener('scroll', handleScroll);
  }, [recalculate]);

  // IntersectionObserver for end-reached detection
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    // Create a sentinel element at the bottom
    const sentinel = document.createElement('div');
    sentinel.style.height = '1px';
    sentinel.style.width = '100%';
    sentinelRef.current = sentinel;
    container.appendChild(sentinel);

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          onEndReachedRef.current?.();
        }
      },
      { root: container, rootMargin: '200px' },
    );

    observer.observe(sentinel);

    return () => {
      observer.disconnect();
      sentinel.remove();
    };
  }, []);

  // Recalculate when totalItems or columns change
  useEffect(() => {
    recalculate();
  }, [recalculate]);

  const offsetTop = Math.floor(visibleRange.start / columns) * rowHeight;

  return {
    containerRef,
    visibleRange,
    totalHeight,
    offsetTop,
    setOnEndReached: (callback) => {
      onEndReachedRef.current = callback;
    },
  };
}
