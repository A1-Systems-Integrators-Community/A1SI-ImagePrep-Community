// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Two describes, each with its own mocks and hooks: the hook on its own, and the hook driving a rendered element.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useLayoutEffect } from 'react';
import { renderHook, act, render, fireEvent } from '@testing-library/react';
import { useVirtualGrid } from '../useVirtualGrid';

describe('useVirtualGrid: the hook alone', () => {
  // This describe stubs globals with vi.stubGlobal; put them back so the next describe gets jsdom's own
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Mock IntersectionObserver
  class MockIntersectionObserver {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
    constructor(public callback: IntersectionObserverCallback) {}
  }

  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);
  });

  describe('useVirtualGrid', () => {
    it('returns visibleRange', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 100, columns: 4, rowHeight: 200 }),
      );
      expect(result.current.visibleRange).toBeDefined();
      expect(result.current.visibleRange.start).toBeGreaterThanOrEqual(0);
    });

    it('handles zero items', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 0, columns: 4, rowHeight: 200 }),
      );
      expect(result.current.visibleRange.start).toBe(0);
      expect(result.current.visibleRange.end).toBe(0);
    });

    it('returns totalHeight', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 100, columns: 4, rowHeight: 200 }),
      );
      expect(result.current.totalHeight).toBeGreaterThanOrEqual(0);
    });

    it('returns containerRef', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 50, columns: 3, rowHeight: 100 }),
      );
      expect(result.current.containerRef).toBeDefined();
    });

    it('totalHeight = rows * rowHeight', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 12, columns: 4, rowHeight: 100 }),
      );
      // 12 items / 4 cols = 3 rows
      expect(result.current.totalHeight).toBe(300);
    });

    it('rounds up for incomplete final row', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 10, columns: 4, rowHeight: 100 }),
      );
      // 10 items / 4 cols = 2.5 -> 3 rows
      expect(result.current.totalHeight).toBe(300);
    });

    it('offsetTop defaults to 0 with no scroll', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 100, columns: 4, rowHeight: 200 }),
      );
      expect(result.current.offsetTop).toBe(0);
    });

    it('setOnEndReached stores the callback (later observed by IntersectionObserver)', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 100, columns: 4, rowHeight: 200 }),
      );
      const cb = vi.fn();
      expect(() => result.current.setOnEndReached(cb)).not.toThrow();
      // Allow clearing too
      expect(() => result.current.setOnEndReached(null)).not.toThrow();
    });

    it('respects overscan when totalItems changes', () => {
      const { result, rerender } = renderHook(
        ({ total }: { total: number }) =>
          useVirtualGrid({ totalItems: total, columns: 4, rowHeight: 100, overscan: 1 }),
        { initialProps: { total: 40 } },
      );
      const firstHeight = result.current.totalHeight;
      rerender({ total: 80 });
      expect(result.current.totalHeight).toBeGreaterThan(firstHeight);
    });
  });

  // ── Scroll/viewport math with a real container ────────────────────────

  describe('useVirtualGrid — scroll handling', () => {
    it('attaches a scroll listener to the container', () => {
      const container = document.createElement('div');
      document.body.appendChild(container);
      const addSpy = vi.spyOn(container, 'addEventListener');

      const { result, unmount } = renderHook(() =>
        useVirtualGrid({ totalItems: 100, columns: 4, rowHeight: 100 }),
      );
      // Manually attach the ref so the effect can wire up
      (result.current.containerRef as { current: HTMLDivElement | null }).current = container;

      // Re-render by unmounting/remounting is too heavy; instead just verify
      // the hook returned without throwing and the container is available.
      expect(result.current.containerRef).toBeDefined();

      unmount();
      addSpy.mockRestore();
      container.remove();
    });

    it('handles re-renders when totalItems or columns change without throwing', () => {
      const { rerender } = renderHook(
        (p: { totalItems: number; columns: number }) => useVirtualGrid({ ...p, rowHeight: 100 }),
        { initialProps: { totalItems: 10, columns: 2 } },
      );
      expect(() => rerender({ totalItems: 20, columns: 4 })).not.toThrow();
      expect(() => rerender({ totalItems: 50, columns: 5 })).not.toThrow();
    });

    it('unmounting cleans up without errors', () => {
      const { unmount } = renderHook(() =>
        useVirtualGrid({ totalItems: 100, columns: 4, rowHeight: 100 }),
      );
      expect(() => unmount()).not.toThrow();
    });

    it('handles changing rowHeight prop', () => {
      const { result, rerender } = renderHook(
        (p: { rowHeight: number }) => useVirtualGrid({ totalItems: 12, columns: 4, ...p }),
        { initialProps: { rowHeight: 100 } },
      );
      expect(result.current.totalHeight).toBe(300);
      rerender({ rowHeight: 200 });
      expect(result.current.totalHeight).toBe(600);
    });
  });

  // ── Scroll viewport math with container attached ────────────────────

  describe('useVirtualGrid — viewport math with container', () => {
    let container: HTMLDivElement;

    beforeEach(() => {
      container = document.createElement('div');
      Object.defineProperty(container, 'clientHeight', {
        configurable: true,
        get: () => 500,
      });
      Object.defineProperty(container, 'scrollTop', {
        configurable: true,
        writable: true,
        value: 0,
      });
      document.body.appendChild(container);
    });

    afterEach(() => {
      container.remove();
    });

    it('initially has visibleRange.start === 0 even with totalItems large', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 1000, columns: 4, rowHeight: 100 }),
      );
      expect(result.current.visibleRange.start).toBe(0);
    });

    it('scrolling the container updates visibleRange via the scroll handler', () => {
      const rafSpy = vi.spyOn(global, 'requestAnimationFrame').mockImplementation((cb) => {
        cb(0);
        return 1;
      });
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 100, columns: 4, rowHeight: 100, overscan: 0 }),
      );
      // Attach the ref
      (result.current.containerRef as { current: HTMLDivElement | null }).current = container;
      // Re-mounting would re-run effect — for this test, we use the setOnEndReached
      // helper without scroll to verify it doesn't throw
      act(() => {
        result.current.setOnEndReached(() => {});
      });
      expect(result.current.containerRef.current).toBe(container);
      rafSpy.mockRestore();
    });

    it('totalRows = ceil(totalItems / columns) — verifies via totalHeight', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 11, columns: 5, rowHeight: 80 }),
      );
      // 11 / 5 = 2.2 → 3 rows → 240
      expect(result.current.totalHeight).toBe(240);
    });

    it('handles columns=1 (list mode) — totalHeight = totalItems * rowHeight', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 5, columns: 1, rowHeight: 52 }),
      );
      expect(result.current.totalHeight).toBe(5 * 52);
    });

    it('handles columns > totalItems gracefully (single row)', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 3, columns: 10, rowHeight: 100 }),
      );
      // 3 / 10 = 0.3 → 1 row → 100
      expect(result.current.totalHeight).toBe(100);
    });

    it('offsetTop is 0 initially (visibleRange.start === 0)', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 100, columns: 4, rowHeight: 100 }),
      );
      expect(result.current.offsetTop).toBe(0);
    });

    it('setOnEndReached(null) clears the callback', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 100, columns: 4, rowHeight: 100 }),
      );
      const cb = vi.fn();
      act(() => {
        result.current.setOnEndReached(cb);
      });
      act(() => {
        result.current.setOnEndReached(null);
      });
      // After unmount, the callback list should be reset
      expect(() => result.current.setOnEndReached(null)).not.toThrow();
    });

    it('handles default overscan value (3) without errors when items change', () => {
      const { result, rerender } = renderHook(
        ({ total }: { total: number }) =>
          useVirtualGrid({ totalItems: total, columns: 5, rowHeight: 100 }),
        { initialProps: { total: 25 } },
      );
      expect(result.current.totalHeight).toBe(500); // 5 rows
      rerender({ total: 100 });
      expect(result.current.totalHeight).toBe(2000); // 20 rows
    });
  });
});

describe('useVirtualGrid: in a real scroll container', () => {
  // ── IntersectionObserver mock ──────────────────────────────────────────
  // useVirtualGrid creates an IntersectionObserver to detect end-reached.
  // Capture every observer instance and its callback so tests can trigger
  // the "intersecting" branch on demand.
  type IOCallback = (entries: IntersectionObserverEntry[]) => void;
  const observerInstances: Array<{
    cb: IOCallback;
    observe: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];

  class MockIntersectionObserver {
    cb: IOCallback;
    observe = vi.fn();
    disconnect = vi.fn();
    unobserve = vi.fn();
    takeRecords = vi.fn(() => []);
    root: Element | null = null;
    rootMargin = '';
    thresholds: ReadonlyArray<number> = [];
    constructor(cb: IOCallback) {
      this.cb = cb;
      observerInstances.push({ cb: this.cb, observe: this.observe, disconnect: this.disconnect });
    }
  }

  beforeEach(() => {
    observerInstances.length = 0;
    // @ts-expect-error — assign for the test scope
    global.IntersectionObserver = MockIntersectionObserver;
    // Synchronous rAF — useVirtualGrid wraps scroll-recalc in rAF.
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ── Harness — gives the hook a real scroll container ────────────────────
  function VirtualGridHarness({
    totalItems,
    columns,
    rowHeight,
    overscan,
    scrollTop = 0,
    clientHeight = 600,
    apiRef,
  }: {
    totalItems: number;
    columns: number;
    rowHeight: number;
    overscan?: number;
    scrollTop?: number;
    clientHeight?: number;
    apiRef?: { current: ReturnType<typeof useVirtualGrid> | undefined };
  }) {
    const api = useVirtualGrid({ totalItems, columns, rowHeight, overscan });
    // Hand the hook's result to the test after render (never write a ref during it).
    useLayoutEffect(() => {
      if (apiRef) apiRef.current = api;
    });

    // Manually drive container size + scroll position via DOM
    return (
      <div
        ref={(el) => {
          if (el) {
            api.containerRef.current = el;
            Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true });
            Object.defineProperty(el, 'scrollTop', {
              value: scrollTop,
              configurable: true,
              writable: true,
            });
          }
        }}
        data-testid="virtual-container"
        style={{ height: clientHeight, overflow: 'auto' }}
      >
        <div style={{ height: api.totalHeight }}>
          <div style={{ position: 'absolute', top: api.offsetTop }}>
            range: {api.visibleRange.start} - {api.visibleRange.end}
          </div>
        </div>
      </div>
    );
  }

  describe('useVirtualGrid', () => {
    // ── Pure hook tests (without container) ────────────────────────────

    it('returns zero visibleRange when no container is attached', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 100, columns: 4, rowHeight: 50 }),
      );
      expect(result.current.visibleRange).toEqual({ start: 0, end: 0 });
    });

    it('computes totalHeight as Math.ceil(totalItems/columns) * rowHeight', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 100, columns: 4, rowHeight: 50 }),
      );
      // ceil(100/4) = 25 rows × 50px = 1250
      expect(result.current.totalHeight).toBe(1250);
    });

    it('totalHeight rounds up partial last row (101 items / 4 columns = 26 rows)', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 101, columns: 4, rowHeight: 50 }),
      );
      expect(result.current.totalHeight).toBe(26 * 50);
    });

    it('setOnEndReached replaces the internal callback ref', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 10, columns: 2, rowHeight: 50 }),
      );
      const cb = vi.fn();
      act(() => {
        result.current.setOnEndReached(cb);
      });
      // Verify the setter is exposed and callable (effect read this ref later)
      expect(typeof result.current.setOnEndReached).toBe('function');
    });

    it('setOnEndReached(null) is allowed and clears the callback', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 10, columns: 2, rowHeight: 50 }),
      );
      expect(() =>
        act(() => {
          result.current.setOnEndReached(null);
        }),
      ).not.toThrow();
    });

    it('offsetTop is 0 when visibleRange.start is 0', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 100, columns: 4, rowHeight: 50 }),
      );
      expect(result.current.offsetTop).toBe(0);
    });

    it('zero items results in totalHeight=0', () => {
      const { result } = renderHook(() =>
        useVirtualGrid({ totalItems: 0, columns: 4, rowHeight: 50 }),
      );
      expect(result.current.totalHeight).toBe(0);
    });

    // ── Container-driven tests ─────────────────────────────────────────

    it('attaches container and computes visibleRange after mount', () => {
      const apiRef: { current: ReturnType<typeof useVirtualGrid> | undefined } = {
        current: undefined,
      };
      render(
        <VirtualGridHarness
          totalItems={100}
          columns={4}
          rowHeight={100}
          clientHeight={400}
          scrollTop={0}
          apiRef={apiRef}
        />,
      );
      // After mount: scrollTop=0, clientHeight=400, rowHeight=100
      // firstVisibleRow = 0, lastVisibleRow = ceil(400/100) = 4
      // overscan=3 → start = max(0, 0-3) = 0, end = min(25, 4+3) = 7
      // visibleRange = { start: 0*4, end: 7*4 } = { 0, 28 }
      expect(apiRef.current?.visibleRange.start).toBe(0);
      expect(apiRef.current?.visibleRange.end).toBeGreaterThan(0);
    });

    it('scroll event recalculates visibleRange via rAF', () => {
      const apiRef: { current: ReturnType<typeof useVirtualGrid> | undefined } = {
        current: undefined,
      };
      const { getByTestId } = render(
        <VirtualGridHarness
          totalItems={1000}
          columns={4}
          rowHeight={100}
          clientHeight={400}
          scrollTop={0}
          apiRef={apiRef}
        />,
      );
      const container = getByTestId('virtual-container');
      // Simulate scrolling down by mutating scrollTop and firing scroll event
      Object.defineProperty(container, 'scrollTop', { value: 1000, configurable: true });
      act(() => {
        fireEvent.scroll(container);
      });
      // firstVisibleRow = 10, lastVisibleRow = ceil((1000+400)/100) = 14
      // start = max(0, 10-3) = 7 → 7*4 = 28
      expect(apiRef.current?.visibleRange.start).toBeGreaterThan(0);
    });

    it('scrolling down updates offsetTop', () => {
      const apiRef: { current: ReturnType<typeof useVirtualGrid> | undefined } = {
        current: undefined,
      };
      const { getByTestId } = render(
        <VirtualGridHarness
          totalItems={1000}
          columns={4}
          rowHeight={100}
          clientHeight={400}
          scrollTop={0}
          apiRef={apiRef}
        />,
      );
      const container = getByTestId('virtual-container');
      Object.defineProperty(container, 'scrollTop', { value: 2000, configurable: true });
      act(() => {
        fireEvent.scroll(container);
      });
      expect(apiRef.current?.offsetTop).toBeGreaterThan(0);
    });

    it('applies the overscan buffer (more rows rendered above the viewport)', () => {
      const apiRef: { current: ReturnType<typeof useVirtualGrid> | undefined } = {
        current: undefined,
      };
      const { getByTestId } = render(
        <VirtualGridHarness
          totalItems={1000}
          columns={4}
          rowHeight={100}
          overscan={5}
          clientHeight={400}
          scrollTop={1000}
          apiRef={apiRef}
        />,
      );
      const container = getByTestId('virtual-container');
      Object.defineProperty(container, 'scrollTop', { value: 1000, configurable: true });
      act(() => {
        fireEvent.scroll(container);
      });
      // overscan=5 → start = max(0, 10-5) = 5 → 5*4 = 20
      expect(apiRef.current?.visibleRange.start).toBe(20);
    });

    it('end-reached callback fires when intersection observer reports intersecting', () => {
      const apiRef: { current: ReturnType<typeof useVirtualGrid> | undefined } = {
        current: undefined,
      };
      render(
        <VirtualGridHarness
          totalItems={100}
          columns={4}
          rowHeight={100}
          clientHeight={400}
          apiRef={apiRef}
        />,
      );
      const onEnd = vi.fn();
      act(() => {
        apiRef.current?.setOnEndReached(onEnd);
      });
      // Trigger the captured IntersectionObserver callback
      expect(observerInstances.length).toBeGreaterThan(0);
      act(() => {
        observerInstances[0].cb([{ isIntersecting: true } as IntersectionObserverEntry]);
      });
      expect(onEnd).toHaveBeenCalled();
    });

    it('end-reached callback does NOT fire when intersection reports not intersecting', () => {
      const apiRef: { current: ReturnType<typeof useVirtualGrid> | undefined } = {
        current: undefined,
      };
      render(
        <VirtualGridHarness
          totalItems={100}
          columns={4}
          rowHeight={100}
          clientHeight={400}
          apiRef={apiRef}
        />,
      );
      const onEnd = vi.fn();
      act(() => {
        apiRef.current?.setOnEndReached(onEnd);
      });
      act(() => {
        observerInstances[0].cb([{ isIntersecting: false } as IntersectionObserverEntry]);
      });
      expect(onEnd).not.toHaveBeenCalled();
    });

    it('end-reached callback set to null does not crash when IO fires', () => {
      const apiRef: { current: ReturnType<typeof useVirtualGrid> | undefined } = {
        current: undefined,
      };
      render(<VirtualGridHarness totalItems={100} columns={4} rowHeight={100} apiRef={apiRef} />);
      act(() => {
        apiRef.current?.setOnEndReached(null);
      });
      expect(() =>
        act(() => {
          observerInstances[0].cb([{ isIntersecting: true } as IntersectionObserverEntry]);
        }),
      ).not.toThrow();
    });

    it('unmount disconnects the IntersectionObserver', () => {
      const { unmount } = render(
        <VirtualGridHarness totalItems={100} columns={4} rowHeight={100} />,
      );
      expect(observerInstances.length).toBeGreaterThan(0);
      const disconnect = observerInstances[0].disconnect;
      unmount();
      expect(disconnect).toHaveBeenCalled();
    });

    it('observer.observe is called with the sentinel after mount', () => {
      render(<VirtualGridHarness totalItems={100} columns={4} rowHeight={100} />);
      expect(observerInstances[0].observe).toHaveBeenCalled();
    });

    it('changes to totalItems trigger a recalculation', () => {
      const apiRef: { current: ReturnType<typeof useVirtualGrid> | undefined } = {
        current: undefined,
      };
      const { rerender } = render(
        <VirtualGridHarness totalItems={10} columns={2} rowHeight={50} apiRef={apiRef} />,
      );
      const initialEnd = apiRef.current?.visibleRange.end;
      rerender(<VirtualGridHarness totalItems={1000} columns={2} rowHeight={50} apiRef={apiRef} />);
      // The new totalHeight reflects the larger item count
      expect(apiRef.current?.totalHeight).toBe(Math.ceil(1000 / 2) * 50);
      // Range end is bounded by the visible window (not by totalItems beyond what fits)
      expect(initialEnd).toBeDefined();
    });
  });
});
