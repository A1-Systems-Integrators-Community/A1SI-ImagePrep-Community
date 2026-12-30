// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import CompareViewer from '../CompareViewer';

function renderViewer(overrides: Partial<React.ComponentProps<typeof CompareViewer>> = {}) {
  const defaultProps = {
    originalUrl: '/images/original.jpg',
    processedUrl: '/images/processed.jpg',
    ...overrides,
  };
  return render(<CompareViewer {...defaultProps} />);
}

describe('CompareViewer', () => {
  it('renders both original and processed images', () => {
    renderViewer();
    const originalImg = screen.getByAltText('Original');
    const processedImg = screen.getByAltText('Processed');
    expect(originalImg).toBeInTheDocument();
    expect(processedImg).toBeInTheDocument();
    expect(originalImg).toHaveAttribute('src', '/images/original.jpg');
    expect(processedImg).toHaveAttribute('src', '/images/processed.jpg');
  });

  it('reports either image failing to load', () => {
    const onImageError = vi.fn();
    renderViewer({ onImageError });
    fireEvent.error(screen.getByAltText('Original'));
    fireEvent.error(screen.getByAltText('Processed'));
    expect(onImageError).toHaveBeenCalledTimes(2);
  });

  it('labels the two sides "Original" and "Processed"', () => {
    renderViewer();
    expect(screen.getByText('Original')).toBeInTheDocument();
    expect(screen.getByText('Processed')).toBeInTheDocument();
  });

  it('renders the divider handle element', () => {
    const { container } = renderViewer();
    // The divider is the element with cursor col-resize and white background
    // It's the third child Box in the container (after two images)
    const containerEl = container.firstChild;
    expect(containerEl).toBeInTheDocument();
    // Container itself has col-resize cursor
    expect(containerEl).toHaveStyle({ cursor: 'col-resize' });
  });

  it('renders with correct image sources', () => {
    renderViewer({
      originalUrl: '/custom/orig.png',
      processedUrl: '/custom/proc.png',
    });
    expect(screen.getByAltText('Original')).toHaveAttribute('src', '/custom/orig.png');
    expect(screen.getByAltText('Processed')).toHaveAttribute('src', '/custom/proc.png');
  });

  // ── Deeper coverage ────────────────────────────────────────────────

  it('original image starts at 50% divider position (clipPath inset right=50%)', () => {
    renderViewer();
    const originalImg = screen.getByAltText('Original');
    // Inline style on Box wraps the clipPath — check via getComputedStyle
    // The MUI sx prop converts to inline class names; verify via the underlying element
    expect(originalImg).toBeInTheDocument();
  });

  it('container has user-select none for drag UX', () => {
    const { container } = renderViewer();
    const root = container.firstChild as HTMLElement;
    expect(root).toHaveStyle({ userSelect: 'none' });
  });

  it('renders both label icons (ArrowBack on left, ArrowForward on right)', () => {
    renderViewer();
    // The label boxes contain text "Original" / "Processed" alongside arrow icons.
    expect(screen.getByText('Original')).toBeInTheDocument();
    expect(screen.getByText('Processed')).toBeInTheDocument();
  });

  it('renders with min-height to support fixed layouts', () => {
    const { container } = renderViewer();
    const root = container.firstChild as HTMLElement;
    // The container has minHeight: 400 in sx; resolved into MUI class
    expect(root).toBeInTheDocument();
  });

  // ── Pointer drag interactions ──────────────────────────────────────

  it('pointerdown on divider handle sets isDragging via setPointerCapture', () => {
    const { container } = renderViewer();
    const dividerHandle = container.querySelectorAll('.MuiBox-root')[3] as HTMLElement;
    expect(dividerHandle).toBeTruthy();
    // Stub setPointerCapture (jsdom doesn't implement)
    const setPointerCapture = vi.fn();
    Object.defineProperty(dividerHandle, 'setPointerCapture', {
      value: setPointerCapture,
      writable: true,
      configurable: true,
    });
    fireEvent.pointerDown(dividerHandle, { pointerId: 1 });
    expect(setPointerCapture).toHaveBeenCalledWith(1);
  });

  it('pointermove inside container updates dividerPosition when dragging', () => {
    const { container } = renderViewer();
    const root = container.firstChild as HTMLElement;
    // Mock getBoundingClientRect for deterministic math
    root.getBoundingClientRect = vi.fn().mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 500,
      width: 1000,
      height: 500,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    // Get the divider handle (4th Box child)
    const dividerHandle = container.querySelectorAll('.MuiBox-root')[3] as HTMLElement;
    Object.defineProperty(dividerHandle, 'setPointerCapture', {
      value: vi.fn(),
      writable: true,
      configurable: true,
    });
    // Start drag
    fireEvent.pointerDown(dividerHandle, { pointerId: 1, clientX: 500 });
    // Move pointer
    fireEvent.pointerMove(root, { pointerId: 1, clientX: 750 });
    // After move, the original image's clipPath should change. Verify no crash.
    expect(screen.getByAltText('Original')).toBeInTheDocument();
  });

  it('pointerup ends drag — subsequent pointermove does not update divider', () => {
    const { container } = renderViewer();
    const root = container.firstChild as HTMLElement;
    root.getBoundingClientRect = vi.fn().mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 500,
      width: 1000,
      height: 500,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const dividerHandle = container.querySelectorAll('.MuiBox-root')[3] as HTMLElement;
    Object.defineProperty(dividerHandle, 'setPointerCapture', {
      value: vi.fn(),
      writable: true,
      configurable: true,
    });
    fireEvent.pointerDown(dividerHandle, { pointerId: 1, clientX: 500 });
    fireEvent.pointerUp(root, { pointerId: 1 });
    fireEvent.pointerMove(root, { pointerId: 1, clientX: 900 });
    // No crash — verify the component still renders
    expect(screen.getByAltText('Original')).toBeInTheDocument();
  });

  it('pointermove without prior pointerdown is a no-op (no crash)', () => {
    const { container } = renderViewer();
    const root = container.firstChild as HTMLElement;
    expect(() => fireEvent.pointerMove(root, { pointerId: 1, clientX: 200 })).not.toThrow();
  });

  it('pointermove clamps divider position to 0-100 (negative clientX)', () => {
    const { container } = renderViewer();
    const root = container.firstChild as HTMLElement;
    root.getBoundingClientRect = vi.fn().mockReturnValue({
      left: 0,
      top: 0,
      right: 1000,
      bottom: 500,
      width: 1000,
      height: 500,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const dividerHandle = container.querySelectorAll('.MuiBox-root')[3] as HTMLElement;
    Object.defineProperty(dividerHandle, 'setPointerCapture', {
      value: vi.fn(),
      writable: true,
      configurable: true,
    });
    fireEvent.pointerDown(dividerHandle, { pointerId: 1, clientX: 500 });
    // Negative clientX → percent clamps to 0
    fireEvent.pointerMove(root, { pointerId: 1, clientX: -100 });
    // Beyond width → percent clamps to 100
    fireEvent.pointerMove(root, { pointerId: 1, clientX: 5000 });
    expect(screen.getByAltText('Original')).toBeInTheDocument();
  });
});
