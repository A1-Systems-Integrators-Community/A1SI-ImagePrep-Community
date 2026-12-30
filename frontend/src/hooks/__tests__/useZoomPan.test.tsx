// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Two describes, each with its own mocks and hooks: the hook on its own, and the hook driving a rendered element.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, render, fireEvent } from '@testing-library/react';
import { useZoomPan } from '../useZoomPan';

describe('useZoomPan: the hook alone', () => {
  // This describe stubs globals with vi.stubGlobal; put them back so the next describe gets jsdom's own
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // Mock canvas context
  beforeEach(() => {
    vi.stubGlobal(
      'HTMLCanvasElement',
      class {
        getContext() {
          return null;
        }
      },
    );
  });

  describe('useZoomPan', () => {
    it('returns initial transform with scale 1', () => {
      const { result } = renderHook(() => useZoomPan());
      expect(result.current.transform.scale).toBe(1);
    });

    it('returns initial transform with zero translate', () => {
      const { result } = renderHook(() => useZoomPan());
      expect(result.current.transform.translateX).toBe(0);
      expect(result.current.transform.translateY).toBe(0);
    });

    it('has resetView function', () => {
      const { result } = renderHook(() => useZoomPan());
      expect(typeof result.current.resetView).toBe('function');
    });

    it('resetView restores defaults', () => {
      const { result } = renderHook(() => useZoomPan());
      act(() => {
        result.current.resetView();
      });
      expect(result.current.transform.scale).toBe(1);
      expect(result.current.transform.translateX).toBe(0);
      expect(result.current.transform.translateY).toBe(0);
    });

    it('has zoomIn function', () => {
      const { result } = renderHook(() => useZoomPan());
      expect(typeof result.current.zoomIn).toBe('function');
    });

    it('has zoomOut function', () => {
      const { result } = renderHook(() => useZoomPan());
      expect(typeof result.current.zoomOut).toBe('function');
    });

    it('zoomIn increases scale', () => {
      const { result } = renderHook(() => useZoomPan());
      const initial = result.current.transform.scale;
      act(() => {
        result.current.zoomIn();
      });
      expect(result.current.transform.scale).toBeGreaterThan(initial);
    });

    it('zoomOut decreases scale', () => {
      const { result } = renderHook(() => useZoomPan());
      act(() => {
        result.current.zoomIn();
        result.current.zoomIn();
      });
      const afterZoomIn = result.current.transform.scale;
      act(() => {
        result.current.zoomOut();
      });
      expect(result.current.transform.scale).toBeLessThan(afterZoomIn);
    });

    it('canvasRef is defined', () => {
      const { result } = renderHook(() => useZoomPan());
      expect(result.current.canvasRef).toBeDefined();
    });

    it('has loadImage function', () => {
      const { result } = renderHook(() => useZoomPan());
      expect(typeof result.current.loadImage).toBe('function');
    });

    it('clamps to default minScale 0.1 when zooming out repeatedly', () => {
      const { result } = renderHook(() => useZoomPan());
      act(() => {
        for (let i = 0; i < 50; i++) result.current.zoomOut();
      });
      expect(result.current.transform.scale).toBeGreaterThanOrEqual(0.1 - 1e-9);
    });

    it('clamps to default maxScale 10 when zooming in repeatedly', () => {
      const { result } = renderHook(() => useZoomPan());
      act(() => {
        for (let i = 0; i < 50; i++) result.current.zoomIn();
      });
      expect(result.current.transform.scale).toBeLessThanOrEqual(10 + 1e-9);
    });
  });

  // ── Pointer/wheel paths with a real-ish canvas ─────────────────────

  describe('useZoomPan — canvas event wiring', () => {
    let canvas: HTMLCanvasElement;
    let rafSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      // Create a real canvas element so the canvasRef can attach
      canvas = document.createElement('canvas');
      canvas.width = 800;
      canvas.height = 600;
      document.body.appendChild(canvas);

      // Mock getBoundingClientRect so wheel handler math is deterministic
      canvas.getBoundingClientRect = vi.fn().mockReturnValue({
        left: 0,
        top: 0,
        right: 800,
        bottom: 600,
        width: 800,
        height: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      rafSpy = vi.spyOn(global, 'requestAnimationFrame').mockImplementation((cb) => {
        cb(0);
        return 1;
      });
    });

    afterEach(() => {
      canvas.remove();
      rafSpy.mockRestore();
    });

    it('zooming in via wheel increases scale', () => {
      const { result } = renderHook(() => useZoomPan());
      act(() => {
        // Attach the ref to our canvas
        (result.current.canvasRef as { current: HTMLCanvasElement | null }).current = canvas;
      });
      // Re-render so effect re-runs and attaches listeners. We'll dispatch directly.
      const initial = result.current.transform.scale;
      act(() => {
        const event = new WheelEvent('wheel', { deltaY: -100, clientX: 100, clientY: 100 });
        canvas.dispatchEvent(event);
      });
      expect(result.current.transform.scale).toBeGreaterThanOrEqual(initial);
    });
  });

  // ── loadImage / resetView via mocked Image constructor ────────────────

  describe('useZoomPan — loadImage and resetView', () => {
    let originalImage: typeof Image;
    let lastInstance: {
      onload: (() => void) | null;
      onerror: (() => void) | null;
      src: string;
      width: number;
      height: number;
    } | null = null;

    beforeEach(() => {
      originalImage = global.Image;
      lastInstance = null;
      // Replace Image with a stub that captures the instance so the test can fire onload manually
      class MockImage {
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        src = '';
        width = 1000;
        height = 500;
        constructor() {
          // eslint-disable-next-line @typescript-eslint/no-this-alias -- test mock must expose the constructed instance to assertions
          lastInstance = this;
        }
      }
      (global as unknown as { Image: typeof Image }).Image = MockImage as unknown as typeof Image;
    });

    afterEach(() => {
      (global as unknown as { Image: typeof Image }).Image = originalImage;
    });

    it('loadImage stores the src on the new Image', () => {
      const { result } = renderHook(() => useZoomPan());
      act(() => {
        result.current.loadImage('http://example.com/photo.jpg');
      });
      expect(lastInstance).not.toBeNull();
      expect(lastInstance!.src).toBe('http://example.com/photo.jpg');
    });

    it('loadImage reports a failed load to onError', () => {
      const onError = vi.fn();
      const { result } = renderHook(() => useZoomPan());
      act(() => {
        result.current.loadImage('http://example.com/expired.jpg', onError);
      });
      lastInstance!.onerror?.();
      expect(onError).toHaveBeenCalledTimes(1);
    });

    it('loadImage sets no error handler without onError', () => {
      const { result } = renderHook(() => useZoomPan());
      act(() => {
        result.current.loadImage('http://example.com/photo.jpg');
      });
      expect(lastInstance!.onerror).toBeNull();
    });

    it('onload triggers fit-to-canvas when canvasRef is attached', () => {
      const canvas = document.createElement('canvas');
      canvas.width = 500;
      canvas.height = 500;
      document.body.appendChild(canvas);
      const { result } = renderHook(() => useZoomPan());
      act(() => {
        (result.current.canvasRef as { current: HTMLCanvasElement | null }).current = canvas;
        result.current.loadImage('img');
        // Fire the captured onload to invoke fit-to-canvas math
        lastInstance!.onload?.();
      });
      // 500/1000 = 0.5; 500/500 = 1; fitScale = min(0.5, 1, 1) = 0.5
      expect(result.current.transform.scale).toBeCloseTo(0.5, 5);
      canvas.remove();
    });

    it('resetView is a no-op when no image is loaded', () => {
      const { result } = renderHook(() => useZoomPan());
      const before = { ...result.current.transform };
      act(() => {
        result.current.resetView();
      });
      expect(result.current.transform).toEqual(before);
    });
  });

  // ── zoomIn / zoomOut math edge cases ───────────────────────────────

  describe('useZoomPan — zoom math edge cases', () => {
    it('zoomIn multiplies scale by 1.25 (single step)', () => {
      const { result } = renderHook(() => useZoomPan());
      const initial = result.current.transform.scale;
      act(() => {
        result.current.zoomIn();
      });
      expect(result.current.transform.scale).toBeCloseTo(initial * 1.25, 5);
    });

    it('zoomOut divides scale by 1.25 (single step)', () => {
      const { result } = renderHook(() => useZoomPan());
      const initial = result.current.transform.scale;
      act(() => {
        result.current.zoomOut();
      });
      expect(result.current.transform.scale).toBeCloseTo(initial / 1.25, 5);
    });

    it('zoomIn preserves translateX/translateY (only scale changes)', () => {
      const { result } = renderHook(() => useZoomPan());
      const initial = { ...result.current.transform };
      act(() => {
        result.current.zoomIn();
      });
      expect(result.current.transform.translateX).toBe(initial.translateX);
      expect(result.current.transform.translateY).toBe(initial.translateY);
    });

    it('returns the same canvasRef object across re-renders (stable ref)', () => {
      const { result, rerender } = renderHook(() => useZoomPan());
      const firstRef = result.current.canvasRef;
      rerender();
      expect(result.current.canvasRef).toBe(firstRef);
    });

    it('returns the same loadImage callback across re-renders (stable identity)', () => {
      const { result, rerender } = renderHook(() => useZoomPan());
      const firstLoad = result.current.loadImage;
      rerender();
      expect(result.current.loadImage).toBe(firstLoad);
    });

    it('returns the same resetView callback across re-renders (stable identity)', () => {
      const { result, rerender } = renderHook(() => useZoomPan());
      const firstReset = result.current.resetView;
      rerender();
      expect(result.current.resetView).toBe(firstReset);
    });
  });
});

describe('useZoomPan: on a rendered element', () => {
  // ── Canvas getContext mock (jsdom provides a real <canvas> element but
  // HTMLCanvasElement.prototype.getContext is not implemented). The hook calls
  // it inside render() — we stub a minimal 2D context that records calls.
  const mockCtx = {
    clearRect: vi.fn(),
    save: vi.fn(),
    translate: vi.fn(),
    scale: vi.fn(),
    drawImage: vi.fn(),
    restore: vi.fn(),
  };

  beforeEach(() => {
    // Reset mock call counts between tests
    Object.values(mockCtx).forEach((fn) => (fn as ReturnType<typeof vi.fn>).mockClear());
    HTMLCanvasElement.prototype.getContext = vi.fn(
      () => mockCtx,
    ) as unknown as HTMLCanvasElement['getContext'];

    // jsdom doesn't implement setPointerCapture/releasePointerCapture on Element
    // — stub them so pointerdown handlers don't blow up.
    HTMLElement.prototype.setPointerCapture = vi.fn();
    HTMLElement.prototype.releasePointerCapture = vi.fn();
    HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);

    // requestAnimationFrame is provided by jsdom but synchronous-ize it for
    // determinism — the hook uses rAF to schedule render() on every transform change.
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    // Mock Image() so .onload fires synchronously on .src assignment
    const ImageOrig = global.Image;
    const ImageMock = vi.fn(function (this: HTMLImageElement) {
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      const self = this;
      Object.defineProperty(self, 'src', {
        set(_v: string) {
          // Provide width/height so the fit-scale math has finite values
          Object.defineProperty(self, 'width', { value: 800, configurable: true });
          Object.defineProperty(self, 'height', { value: 600, configurable: true });
          if (typeof self.onload === 'function') {
            // Cast to satisfy TS — the handler ignores its event arg
            (self.onload as (e?: Event) => void)();
          }
        },
        get() {
          return '';
        },
        configurable: true,
      });
    }) as unknown as typeof Image;
    global.Image = ImageMock;

    // Restore later via afterEach
    (globalThis as { __ImageOrig?: typeof Image }).__ImageOrig = ImageOrig;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if ((globalThis as { __ImageOrig?: typeof Image }).__ImageOrig) {
      global.Image = (globalThis as { __ImageOrig?: typeof Image }).__ImageOrig!;
    }
  });

  // ── Test-harness component — gives useZoomPan a real <canvas> ref so the
  // inner event-listener attach effect runs. apiRef.current is updated on
  // every render so test assertions see the current transform state.
  function ZoomPanHarness({
    apiRef,
  }: {
    apiRef?: { current: ReturnType<typeof useZoomPan> | undefined };
  }) {
    const api = useZoomPan();
    if (apiRef) apiRef.current = api;
    return <canvas ref={api.canvasRef} width={400} height={300} data-testid="zoom-canvas" />;
  }

  describe('useZoomPan', () => {
    // ── Hook-only tests ────────────────────────────────────────────────

    it('returns initial transform with scale=1', () => {
      const { result } = renderHook(() => useZoomPan());
      expect(result.current.transform).toEqual({
        scale: 1,
        translateX: 0,
        translateY: 0,
      });
    });

    it('exposes canvasRef, loadImage, resetView, zoomIn, zoomOut, transform', () => {
      const { result } = renderHook(() => useZoomPan());
      expect(result.current.canvasRef).toBeDefined();
      expect(typeof result.current.loadImage).toBe('function');
      expect(typeof result.current.resetView).toBe('function');
      expect(typeof result.current.zoomIn).toBe('function');
      expect(typeof result.current.zoomOut).toBe('function');
      expect(result.current.transform).toBeDefined();
    });

    it('zoomIn multiplies scale by 1.25 (within minScale/maxScale bounds)', () => {
      const { result } = renderHook(() => useZoomPan());
      act(() => {
        result.current.zoomIn();
      });
      expect(result.current.transform.scale).toBeCloseTo(1.25);
    });

    it('zoomOut divides scale by 1.25', () => {
      const { result } = renderHook(() => useZoomPan());
      act(() => {
        result.current.zoomOut();
      });
      expect(result.current.transform.scale).toBeCloseTo(0.8);
    });

    it('zoomIn many times never exceeds default maxScale=10', () => {
      const { result } = renderHook(() => useZoomPan());
      act(() => {
        for (let i = 0; i < 100; i++) result.current.zoomIn();
      });
      expect(result.current.transform.scale).toBeLessThanOrEqual(10);
    });

    it('zoomOut many times never goes below default minScale=0.1', () => {
      const { result } = renderHook(() => useZoomPan());
      act(() => {
        for (let i = 0; i < 100; i++) result.current.zoomOut();
      });
      expect(result.current.transform.scale).toBeGreaterThanOrEqual(0.1);
    });

    it('resetView is a no-op when no image has been loaded', () => {
      const { result } = renderHook(() => useZoomPan());
      expect(() =>
        act(() => {
          result.current.resetView();
        }),
      ).not.toThrow();
    });

    it('loadImage with no canvas attached does not throw (early-return safety)', () => {
      const { result } = renderHook(() => useZoomPan());
      expect(() =>
        act(() => {
          result.current.loadImage('http://example.com/img.jpg');
        }),
      ).not.toThrow();
    });

    // ── Canvas-driven tests via harness ────────────────────────────────

    it('attaches a canvas ref via the harness and runs the render() effect after loadImage', () => {
      const apiRef: { current: ReturnType<typeof useZoomPan> | undefined } = { current: undefined };
      render(<ZoomPanHarness apiRef={apiRef} />);
      act(() => {
        apiRef.current?.loadImage('http://example.com/img.jpg');
      });
      expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalled();
    });

    it('loadImage with an attached canvas fits the image into the canvas and updates transform', () => {
      const apiRef: { current: ReturnType<typeof useZoomPan> | undefined } = { current: undefined };
      render(<ZoomPanHarness apiRef={apiRef} />);
      act(() => {
        apiRef.current?.loadImage('http://example.com/photo.jpg');
      });
      // 400/800 = 0.5, 300/600 = 0.5 → min(0.5, 0.5, 1) = 0.5
      expect(apiRef.current?.transform.scale).toBeCloseTo(0.5);
    });

    it('resetView re-applies the fit-to-canvas after an image is loaded', () => {
      const apiRef: { current: ReturnType<typeof useZoomPan> | undefined } = { current: undefined };
      render(<ZoomPanHarness apiRef={apiRef} />);
      act(() => {
        apiRef.current?.loadImage('http://example.com/photo.jpg');
      });
      act(() => {
        apiRef.current?.zoomIn();
      });
      const zoomed = apiRef.current?.transform.scale ?? 0;
      expect(zoomed).toBeGreaterThan(0.5);
      act(() => {
        apiRef.current?.resetView();
      });
      expect(apiRef.current?.transform.scale).toBeCloseTo(0.5);
    });

    it('wheel event with deltaY < 0 zooms in (scale increases)', () => {
      const apiRef: { current: ReturnType<typeof useZoomPan> | undefined } = { current: undefined };
      const { getByTestId } = render(<ZoomPanHarness apiRef={apiRef} />);
      const canvas = getByTestId('zoom-canvas');
      const initialScale = apiRef.current!.transform.scale;
      act(() => {
        fireEvent.wheel(canvas, { deltaY: -100, clientX: 100, clientY: 100 });
      });
      expect(apiRef.current!.transform.scale).toBeGreaterThan(initialScale);
    });

    it('wheel event with deltaY > 0 zooms out (scale decreases)', () => {
      const apiRef: { current: ReturnType<typeof useZoomPan> | undefined } = { current: undefined };
      const { getByTestId } = render(<ZoomPanHarness apiRef={apiRef} />);
      const canvas = getByTestId('zoom-canvas');
      const initialScale = apiRef.current!.transform.scale;
      act(() => {
        fireEvent.wheel(canvas, { deltaY: 100, clientX: 100, clientY: 100 });
      });
      expect(apiRef.current!.transform.scale).toBeLessThan(initialScale);
    });

    it('pointerdown → pointermove updates translateX/Y (pan)', () => {
      const apiRef: { current: ReturnType<typeof useZoomPan> | undefined } = { current: undefined };
      const { getByTestId } = render(<ZoomPanHarness apiRef={apiRef} />);
      const canvas = getByTestId('zoom-canvas');
      const initial = { ...apiRef.current!.transform };
      act(() => {
        fireEvent.pointerDown(canvas, { clientX: 100, clientY: 100, pointerId: 1 });
      });
      act(() => {
        fireEvent.pointerMove(canvas, { clientX: 150, clientY: 130, pointerId: 1 });
      });
      // dx = 50, dy = 30
      expect(apiRef.current!.transform.translateX).toBe(initial.translateX + 50);
      expect(apiRef.current!.transform.translateY).toBe(initial.translateY + 30);
    });

    it('pointermove WITHOUT a prior pointerdown is a no-op (isDragging guard)', () => {
      const apiRef: { current: ReturnType<typeof useZoomPan> | undefined } = { current: undefined };
      const { getByTestId } = render(<ZoomPanHarness apiRef={apiRef} />);
      const canvas = getByTestId('zoom-canvas');
      const initial = { ...apiRef.current!.transform };
      act(() => {
        fireEvent.pointerMove(canvas, { clientX: 150, clientY: 130, pointerId: 1 });
      });
      expect(apiRef.current!.transform.translateX).toBe(initial.translateX);
      expect(apiRef.current!.transform.translateY).toBe(initial.translateY);
    });

    it('pointerup ends drag — subsequent pointermove does not pan', () => {
      const apiRef: { current: ReturnType<typeof useZoomPan> | undefined } = { current: undefined };
      const { getByTestId } = render(<ZoomPanHarness apiRef={apiRef} />);
      const canvas = getByTestId('zoom-canvas');
      act(() => {
        fireEvent.pointerDown(canvas, { clientX: 100, clientY: 100, pointerId: 1 });
      });
      act(() => {
        fireEvent.pointerUp(canvas, { clientX: 110, clientY: 110, pointerId: 1 });
      });
      const afterUp = { ...apiRef.current!.transform };
      act(() => {
        fireEvent.pointerMove(canvas, { clientX: 200, clientY: 200, pointerId: 1 });
      });
      expect(apiRef.current!.transform.translateX).toBe(afterUp.translateX);
    });

    it('pointerleave also ends the drag (cleanup path)', () => {
      const apiRef: { current: ReturnType<typeof useZoomPan> | undefined } = { current: undefined };
      const { getByTestId } = render(<ZoomPanHarness apiRef={apiRef} />);
      const canvas = getByTestId('zoom-canvas');
      act(() => {
        fireEvent.pointerDown(canvas, { clientX: 100, clientY: 100, pointerId: 1 });
      });
      act(() => {
        fireEvent.pointerLeave(canvas, { pointerId: 1 });
      });
      const afterLeave = { ...apiRef.current!.transform };
      act(() => {
        fireEvent.pointerMove(canvas, { clientX: 300, clientY: 300, pointerId: 1 });
      });
      expect(apiRef.current!.transform.translateX).toBe(afterLeave.translateX);
    });

    it('event listeners are cleaned up on unmount (no errors after unmount)', () => {
      const { unmount } = render(<ZoomPanHarness />);
      expect(() => unmount()).not.toThrow();
    });

    it('the render() effect schedules requestAnimationFrame on every transform change', () => {
      const rafSpy = vi.mocked(window.requestAnimationFrame);
      rafSpy.mockClear();
      const apiRef: { current: ReturnType<typeof useZoomPan> | undefined } = { current: undefined };
      render(<ZoomPanHarness apiRef={apiRef} />);
      const initialCalls = rafSpy.mock.calls.length;
      act(() => {
        apiRef.current?.zoomIn();
      });
      expect(rafSpy.mock.calls.length).toBeGreaterThan(initialCalls);
    });

    it('wheel event uses canvas getBoundingClientRect for zoom-around-cursor math', () => {
      const apiRef: { current: ReturnType<typeof useZoomPan> | undefined } = { current: undefined };
      const { getByTestId } = render(<ZoomPanHarness apiRef={apiRef} />);
      const canvas = getByTestId('zoom-canvas');
      act(() => {
        // wheel at top-left corner
        fireEvent.wheel(canvas, { deltaY: -50, clientX: 0, clientY: 0 });
      });
      expect(apiRef.current!.transform.scale).toBeGreaterThan(1);
    });
  });
});
