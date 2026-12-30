// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ImageViewer from '../ImageViewer';

const loadImage = vi.fn();
const resetView = vi.fn();
const zoomIn = vi.fn();
const zoomOut = vi.fn();

vi.mock('@/hooks/useZoomPan', () => ({
  useZoomPan: () => ({
    canvasRef: { current: null },
    transform: { scale: 1.5, translateX: 0, translateY: 0 },
    loadImage,
    resetView,
    zoomIn,
    zoomOut,
  }),
}));

describe('ImageViewer', () => {
  it('renders a canvas with the provided alt text via aria-label', () => {
    render(<ImageViewer src="http://example.com/x.jpg" alt="My picture" />);
    expect(screen.getByRole('img', { name: /my picture/i })).toBeInTheDocument();
  });

  it('falls back to "Image viewer" aria label when alt is omitted', () => {
    render(<ImageViewer src="http://example.com/x.jpg" />);
    expect(screen.getByRole('img', { name: /image viewer/i })).toBeInTheDocument();
  });

  it('loads the image when src changes', () => {
    loadImage.mockClear();
    const { rerender } = render(<ImageViewer src="a.jpg" />);
    expect(loadImage).toHaveBeenCalledWith('a.jpg', expect.any(Function));
    rerender(<ImageViewer src="b.jpg" />);
    expect(loadImage).toHaveBeenCalledWith('b.jpg', expect.any(Function));
  });

  it('reports a failed load to the latest onError without loading the image again', () => {
    loadImage.mockClear();
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<ImageViewer src="a.jpg" onError={first} />);
    rerender(<ImageViewer src="a.jpg" onError={second} />);
    expect(loadImage).toHaveBeenCalledTimes(1);

    const reportError = loadImage.mock.calls[0][1] as () => void;
    reportError();
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });

  it('tolerates a failed load without an onError', () => {
    loadImage.mockClear();
    render(<ImageViewer src="a.jpg" />);
    const reportError = loadImage.mock.calls[0][1] as () => void;
    expect(() => reportError()).not.toThrow();
  });

  it('renders the zoom percentage from transform.scale', () => {
    render(<ImageViewer src="x.jpg" />);
    expect(screen.getByText('150%')).toBeInTheDocument();
  });

  it('calls zoomIn when the zoom-in button is clicked', () => {
    zoomIn.mockClear();
    render(<ImageViewer src="x.jpg" />);
    fireEvent.click(screen.getAllByRole('button')[1]);
    expect(zoomIn).toHaveBeenCalled();
  });

  it('calls zoomOut when the zoom-out button is clicked', () => {
    zoomOut.mockClear();
    render(<ImageViewer src="x.jpg" />);
    fireEvent.click(screen.getAllByRole('button')[0]);
    expect(zoomOut).toHaveBeenCalled();
  });

  it('calls resetView when the fit-to-screen button is clicked', () => {
    resetView.mockClear();
    render(<ImageViewer src="x.jpg" />);
    fireEvent.click(screen.getAllByRole('button')[2]);
    expect(resetView).toHaveBeenCalled();
  });

  it('cleans up the window resize listener on unmount', () => {
    const removeSpy = vi.spyOn(window, 'removeEventListener');
    const { unmount } = render(<ImageViewer src="x.jpg" />);
    unmount();
    // 'resize' was registered during effect mount
    expect(removeSpy).toHaveBeenCalledWith('resize', expect.any(Function));
    removeSpy.mockRestore();
  });
});
