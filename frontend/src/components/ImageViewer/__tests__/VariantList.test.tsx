// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import VariantList from '../VariantList';
import * as api from '@/api/endpoints';
import type { OutputImage } from '@/types';

vi.mock('@/api/endpoints', () => ({
  listImageOutputs: vi.fn(),
}));

function makeOutput(id: string, overrides: Partial<OutputImage> = {}): OutputImage {
  return {
    id,
    source: 'src-1',
    job: 'job-1',
    file_url: `https://cdn/${id}.jpg`,
    preset_label: `Preset ${id}`,
    format: 'jpeg',
    width: 800,
    height: 600,
    file_size: 100_000,
    quality: 85,
    ai_detection_score: null,
    ai_detection_engine: null,
    ai_score_details: null,
    exif_data: null,
    created_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('VariantList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows the loading state initially', () => {
    vi.mocked(api.listImageOutputs).mockReturnValue(
      new Promise(() => {}) as never, // never resolves
    );
    render(<VariantList imageId="img-1" onSelectVariant={vi.fn()} onCompare={vi.fn()} />);
    expect(screen.getByText(/loading variants/i)).toBeInTheDocument();
  });

  it('renders empty-state message when no variants exist', async () => {
    vi.mocked(api.listImageOutputs).mockResolvedValueOnce({ data: [] } as never);
    render(<VariantList imageId="img-1" onSelectVariant={vi.fn()} onCompare={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/no processed variants yet/i)).toBeInTheDocument());
  });

  it('renders error state on API failure', async () => {
    vi.mocked(api.listImageOutputs).mockRejectedValueOnce(new Error('fail'));
    render(<VariantList imageId="img-1" onSelectVariant={vi.fn()} onCompare={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(/failed to load variants/i)).toBeInTheDocument());
  });

  it('renders one card per variant with label, dimensions, format, file size', async () => {
    vi.mocked(api.listImageOutputs).mockResolvedValueOnce({
      data: [
        makeOutput('v1', { preset_label: 'Instagram Profile', width: 320, height: 320 }),
        makeOutput('v2', { preset_label: 'Twitter Header', width: 1500, height: 500 }),
      ],
    } as never);
    render(<VariantList imageId="img-1" onSelectVariant={vi.fn()} onCompare={vi.fn()} />);
    await waitFor(() => screen.getByText('Instagram Profile'));
    expect(screen.getByText('Twitter Header')).toBeInTheDocument();
    expect(screen.getByText(/320x320/)).toBeInTheDocument();
    expect(screen.getByText(/1500x500/)).toBeInTheDocument();
  });

  it('calls onSelectVariant when a variant card area is clicked', async () => {
    const onSelectVariant = vi.fn();
    vi.mocked(api.listImageOutputs).mockResolvedValueOnce({
      data: [makeOutput('v1')],
    } as never);
    render(<VariantList imageId="img-1" onSelectVariant={onSelectVariant} onCompare={vi.fn()} />);
    await waitFor(() => screen.getByText('Preset v1'));
    fireEvent.click(screen.getByAltText('Preset v1'));
    expect(onSelectVariant).toHaveBeenCalledWith(expect.objectContaining({ id: 'v1' }));
  });

  it('calls onCompare when the compare IconButton is clicked', async () => {
    const onCompare = vi.fn();
    vi.mocked(api.listImageOutputs).mockResolvedValueOnce({
      data: [makeOutput('v1', { preset_label: 'MyPreset' })],
    } as never);
    render(<VariantList imageId="img-1" onSelectVariant={vi.fn()} onCompare={onCompare} />);
    await waitFor(() => screen.getByText('MyPreset'));
    fireEvent.click(screen.getByRole('button', { name: /compare mypreset with original/i }));
    expect(onCompare).toHaveBeenCalledWith(expect.objectContaining({ id: 'v1' }));
  });

  it('omits the quality suffix when quality is 0', async () => {
    vi.mocked(api.listImageOutputs).mockResolvedValueOnce({
      data: [makeOutput('v1', { quality: 0 })],
    } as never);
    render(<VariantList imageId="img-1" onSelectVariant={vi.fn()} onCompare={vi.fn()} />);
    await waitFor(() => screen.getByText('Preset v1'));
    expect(screen.queryByText(/Q0/)).not.toBeInTheDocument();
  });

  it('includes the quality suffix when quality > 0', async () => {
    vi.mocked(api.listImageOutputs).mockResolvedValueOnce({
      data: [makeOutput('v1', { quality: 90 })],
    } as never);
    render(<VariantList imageId="img-1" onSelectVariant={vi.fn()} onCompare={vi.fn()} />);
    await waitFor(() => screen.getByText('Preset v1'));
    expect(screen.getByText(/Q90/)).toBeInTheDocument();
  });

  it('refetches when imageId changes', async () => {
    vi.mocked(api.listImageOutputs).mockResolvedValue({ data: [] } as never);
    const { rerender } = render(
      <VariantList imageId="img-1" onSelectVariant={vi.fn()} onCompare={vi.fn()} />,
    );
    await waitFor(() => expect(api.listImageOutputs).toHaveBeenCalledWith('img-1'));
    rerender(<VariantList imageId="img-2" onSelectVariant={vi.fn()} onCompare={vi.fn()} />);
    await waitFor(() => expect(api.listImageOutputs).toHaveBeenCalledWith('img-2'));
  });
});
