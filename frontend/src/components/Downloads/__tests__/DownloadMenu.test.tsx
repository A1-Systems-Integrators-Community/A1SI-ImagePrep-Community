// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import DownloadMenu from '../DownloadMenu';
import { saveDownload, ShellDownloadError } from '@/utils/download';
import { useNotificationsStore } from '@/store/notifications';

function toastMessages(): string[] {
  return useNotificationsStore.getState().toasts.map((toast) => toast.message);
}

vi.mock('@/utils/download', async (original) => ({
  ...(await original<typeof import('@/utils/download')>()),
  saveDownload: vi.fn().mockResolvedValue(undefined),
}));

describe('DownloadMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useNotificationsStore.setState({ toasts: [] });
  });

  it('renders download button', () => {
    render(<DownloadMenu imageId="img-1" />);
    expect(screen.getByRole('button', { name: 'Download options' })).toBeInTheDocument();
  });

  it('opens menu on click', () => {
    render(<DownloadMenu imageId="img-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Download options' }));
    expect(screen.getByText('Download Original')).toBeInTheDocument();
  });

  it('shows "Download Original" option for image context', () => {
    render(<DownloadMenu imageId="img-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Download options' }));
    expect(screen.getByText('Download Original')).toBeInTheDocument();
  });

  it('shows "Download All Variants (ZIP)" option for image context', () => {
    render(<DownloadMenu imageId="img-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Download options' }));
    expect(screen.getByText('Download All Variants (ZIP)')).toBeInTheDocument();
  });

  it('shows "Download Batch (ZIP)" option for batch context', () => {
    render(<DownloadMenu batchId="batch-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Download options' }));
    expect(screen.getByText('Download Batch (ZIP)')).toBeInTheDocument();
  });

  it('shows "Download for Platform" option for batch context', () => {
    render(<DownloadMenu batchId="batch-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Download options' }));
    expect(screen.getByText('Download for Platform')).toBeInTheDocument();
  });

  it('shows "No download available" when no imageId or batchId', () => {
    render(<DownloadMenu />);
    fireEvent.click(screen.getByRole('button', { name: 'Download options' }));
    expect(screen.getByText('No download available')).toBeInTheDocument();
  });

  it('asks for the original when Download Original is clicked', async () => {
    render(<DownloadMenu imageId="img-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Download options' }));
    fireEvent.click(screen.getByText('Download Original'));
    await waitFor(() => {
      expect(saveDownload).toHaveBeenCalledWith({ kind: 'image', id: 'img-1' });
    });
  });

  it('asks for the variants when Download All Variants is clicked', async () => {
    render(<DownloadMenu imageId="img-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Download options' }));
    fireEvent.click(screen.getByText(/download all variants/i));
    await waitFor(() => {
      expect(saveDownload).toHaveBeenCalledWith({ kind: 'variants', id: 'img-1' });
    });
  });

  it('asks for the batch when Download Batch is clicked', async () => {
    render(<DownloadMenu batchId="batch-xyz12345" />);
    fireEvent.click(screen.getByRole('button', { name: 'Download options' }));
    fireEvent.click(screen.getByText(/download batch/i));
    await waitFor(() => {
      expect(saveDownload).toHaveBeenCalledWith({ kind: 'batch', id: 'batch-xyz12345' });
    });
  });

  it('opens the Platform submenu when Download for Platform is clicked', async () => {
    render(<DownloadMenu batchId="batch-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Download options' }));
    fireEvent.click(screen.getByText(/download for platform/i));
    // Submenu should reveal platform names
    await waitFor(() => {
      expect(screen.getByText(/linkedin/i)).toBeInTheDocument();
    });
    expect(screen.getByText(/twitter/i)).toBeInTheDocument();
    expect(screen.getByText(/instagram/i)).toBeInTheDocument();
  });

  it('asks for the bundle of a selected platform', async () => {
    render(<DownloadMenu batchId="batch-abc" />);
    fireEvent.click(screen.getByRole('button', { name: 'Download options' }));
    fireEvent.click(screen.getByText(/download for platform/i));
    await waitFor(() => screen.getByText(/linkedin/i));
    fireEvent.click(screen.getByText(/linkedin/i));
    await waitFor(() => {
      expect(saveDownload).toHaveBeenCalledWith({
        kind: 'platform',
        id: 'batch-abc',
        platform: 'linkedin',
      });
    });
  });

  // An image never processed has no variants: the API answers 404, so the item is off.
  it('disables Download All Variants for an image with no processed variants', () => {
    render(<DownloadMenu imageId="img-1" outputsCount={0} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download options' }));
    const item = screen.getByRole('menuitem', { name: /download all variants/i });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveTextContent('Process the image first');
    expect(screen.getByRole('menuitem', { name: /download original/i })).not.toHaveAttribute(
      'aria-disabled',
    );
  });

  it('keeps Download All Variants on when the image has variants', () => {
    render(<DownloadMenu imageId="img-1" outputsCount={2} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download options' }));
    const item = screen.getByRole('menuitem', { name: /download all variants/i });
    expect(item).not.toHaveAttribute('aria-disabled');
    expect(item).not.toHaveTextContent('Process the image first');
  });

  it('says why the shell could not save it, and works again', async () => {
    vi.mocked(saveDownload).mockRejectedValueOnce(
      new ShellDownloadError('There is nothing to download.'),
    );
    render(<DownloadMenu imageId="img-1" outputsCount={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Download options' }));
    fireEvent.click(screen.getByText(/download all variants/i));
    await waitFor(() => {
      expect(toastMessages()).toEqual(['Download failed: There is nothing to download.']);
    });
    // The progress clears, so the button works again.
    expect(screen.getByRole('button', { name: 'Download options' })).toBeEnabled();
    expect(screen.queryByText('Preparing download...')).not.toBeInTheDocument();
  });

  it('says a download failed when there is no reason', async () => {
    vi.mocked(saveDownload).mockRejectedValueOnce(new Error('boom'));
    render(<DownloadMenu batchId="batch-abc" />);
    fireEvent.click(screen.getByRole('button', { name: 'Download options' }));
    fireEvent.click(screen.getByText(/download batch/i));
    await waitFor(() => {
      expect(toastMessages()).toEqual(['Download failed. Try again.']);
    });
  });
});
