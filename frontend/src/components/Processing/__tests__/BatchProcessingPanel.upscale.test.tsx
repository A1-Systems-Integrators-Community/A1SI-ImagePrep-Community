// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { UpscaleEstimate } from '@/types';

let mockOptions: Record<string, unknown> = {};

vi.mock('@/store/processing', () => ({
  useProcessingStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ currentOptions: mockOptions }),
}));
vi.mock('../OptionSetEditor', () => ({
  default: () => <div data-testid="option-set-editor" />,
}));
const mockEstimate = vi.fn();
vi.mock('@/api/endpoints', () => ({
  getUpscaleEstimate: (params: unknown) => mockEstimate(params),
}));

import BatchProcessingPanel from '../BatchProcessingPanel';

const estimate = (over: Partial<UpscaleEstimate> = {}): { data: UpscaleEstimate } => ({
  data: {
    is_estimate: true,
    seconds: 150,
    seconds_min: 90,
    seconds_max: 240,
    tiles: 64,
    backend: 'realesrgan',
    reason_code: null,
    reason: null,
    output_width: 4096,
    output_height: 4096,
    max_input_pixels: 2_000_000,
    calibrated: true,
    calibrating: false,
    ...over,
  },
});

const panel = (images = [{ width: 1024, height: 1024 }]) =>
  render(
    <MemoryRouter>
      <BatchProcessingPanel
        imageCount={images.length}
        images={images}
        isSubmitting={false}
        hasActiveJob={false}
        onProcessAll={vi.fn()}
      />
    </MemoryRouter>,
  );

const processAll = () =>
  screen.getByRole('button', { name: /process all|review the upscale|batch/i });

describe('BatchProcessingPanel upscale estimate', () => {
  beforeEach(() => {
    mockEstimate.mockReset();
    mockOptions = {
      upscale_scale: 4,
      resize_mode: 'fit',
      target_width: null,
      target_height: null,
    };
  });

  it('asks for nothing without an upscale', () => {
    mockOptions = { ...mockOptions, upscale_scale: null };
    panel();
    expect(mockEstimate).not.toHaveBeenCalled();
    expect(screen.queryByText(/Estimate/)).toBeNull();
  });

  it('shows the estimate, labelled, for the largest image after the resize', async () => {
    mockOptions = {
      ...mockOptions,
      resize_mode: 'fit_down',
      target_width: 512,
      target_height: 512,
    };
    mockEstimate.mockResolvedValue(estimate());
    panel([
      { width: 100, height: 100 },
      { width: 2000, height: 1000 },
    ]);
    expect(await screen.findByText(/Estimate:/)).toBeInTheDocument();
    // 2000x1000 fits in 512x512 as 512x256
    expect(mockEstimate).toHaveBeenCalledWith({ width: 512, height: 256, scale: 4 });
    expect(screen.getByText(/about 3 min/)).toBeInTheDocument();
    expect(screen.getByText(/2 min to 4 min/)).toBeInTheDocument();
    expect(processAll()).toBeEnabled();
  });

  it('asks again while the machine is being measured', async () => {
    vi.useFakeTimers();
    try {
      mockEstimate
        .mockResolvedValueOnce(estimate({ calibrated: false, calibrating: true }))
        .mockResolvedValue(estimate());
      panel();
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(screen.getByText(/Measuring this computer/)).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(3100));
      expect(mockEstimate).toHaveBeenCalledTimes(2);
      expect(screen.queryByText(/Measuring this computer/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the Lanczos reason and holds Process All until it is acknowledged', async () => {
    mockEstimate.mockResolvedValue(
      estimate({
        backend: 'lanczos',
        reason_code: 'input_too_large',
        reason: 'The input is over 2 MP.',
      }),
    );
    panel();
    expect(await screen.findByText(/The input is over 2 MP\./)).toBeInTheDocument();
    expect(screen.getByText(/enlarged with Lanczos/)).toBeInTheDocument();
    expect(processAll()).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: /use Lanczos/i }));
    await waitFor(() => expect(processAll()).toBeEnabled());
  });

  it('holds Process All while the estimate is loading, before the Lanczos notice can appear', async () => {
    let answer: (value: unknown) => void = () => {};
    mockEstimate.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    panel();
    expect(screen.getByRole('button', { name: 'Estimating the upscale…' })).toBeDisabled();
    await act(async () => {
      answer(estimate());
    });
    expect(await screen.findByText(/Estimate:/)).toBeInTheDocument();
    expect(processAll()).toBeEnabled();
  });

  it('says the estimate covers the loaded images when the batch is larger', async () => {
    mockEstimate.mockResolvedValue(estimate());
    render(
      <MemoryRouter>
        <BatchProcessingPanel
          imageCount={80}
          images={[{ width: 1024, height: 1024 }]}
          isSubmitting={false}
          hasActiveJob={false}
          onProcessAll={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Based on the images loaded so far/)).toBeInTheDocument();
  });

  it('ends a Lanczos reason with one full stop, whatever it had', async () => {
    mockEstimate.mockResolvedValue(
      estimate({ backend: 'lanczos', reason: 'The input is over the model’s limit ' }),
    );
    panel();
    expect(
      await screen.findByText(/over the model’s limit\. That image is enlarged/),
    ).toBeInTheDocument();
  });

  it('blocks a size the API refuses, with its words', async () => {
    mockEstimate.mockRejectedValue({
      isAxiosError: true,
      response: { data: { detail: 'The output would be too large.', code: 'output_too_large' } },
    });
    panel();
    expect(await screen.findByText('The output would be too large.')).toBeInTheDocument();
    expect(processAll()).toBeDisabled();
  });

  it('does not block when the estimate itself is unavailable', async () => {
    mockEstimate.mockRejectedValue(new Error('network'));
    panel();
    expect(await screen.findByText(/No time estimate for the upscale/)).toBeInTheDocument();
    expect(processAll()).toBeEnabled();
  });

  it('asks for no estimate when no image has a size yet', () => {
    panel([{ width: 0, height: 0 }]);
    expect(mockEstimate).not.toHaveBeenCalled();
  });
});
