// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import JobFailures from '../JobFailures';
import * as api from '@/api/endpoints';

vi.mock('@/api/endpoints', () => ({ getJob: vi.fn(), getImage: vi.fn() }));

const answerJob = (error_summary: unknown) =>
  vi.mocked(api.getJob).mockResolvedValue({ data: { error_summary } } as never);

describe('JobFailures', () => {
  beforeEach(() => {
    vi.mocked(api.getImage).mockImplementation(
      async (id: string) => ({ data: { filename: `${id}.jpg` } }) as never,
    );
  });

  it('names each failed picture with the reason', async () => {
    answerJob([{ image_id: 'sony', error: 'File is not a valid image.' }]);
    render(<JobFailures jobId="job-1" failed={1} />);
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(await screen.findByText('sony.jpg: File is not a valid image.')).toBeInTheDocument();
    expect(api.getJob).toHaveBeenCalledWith('job-1');
  });

  it('shows a failure of the job itself without a name, and names no unknown picture', async () => {
    answerJob([{ error: 'No images to process' }, { image_id: 'unknown', error: 'Unknown error' }]);
    render(<JobFailures jobId="job-1" failed={0} />);
    expect(await screen.findByText('No images to process')).toBeInTheDocument();
    expect(screen.getByText('Unknown error')).toBeInTheDocument();
    expect(api.getImage).not.toHaveBeenCalled();
  });

  it('says when a picture has been deleted, or its name cannot be read', async () => {
    answerJob([
      { image_id: 'gone', error: 'First' },
      { image_id: 'busy', error: 'Second' },
    ]);
    vi.mocked(api.getImage).mockImplementation(async (id: string) => {
      throw { response: { status: id === 'gone' ? 404 : 429 } };
    });
    render(<JobFailures jobId="job-1" failed={2} />);
    expect(await screen.findByText('A deleted image: First')).toBeInTheDocument();
    expect(screen.getByText('An image: Second')).toBeInTheDocument();
  });

  it('names ten and counts the rest', async () => {
    answerJob(Array.from({ length: 13 }, (_, i) => ({ image_id: `p${i}`, error: 'Broken' })));
    render(<JobFailures jobId="job-1" failed={13} />);
    expect(await screen.findByText('and 3 more')).toBeInTheDocument();
    expect(api.getImage).toHaveBeenCalledTimes(10);
  });

  it('shows only entries whose reason is text', async () => {
    answerJob([null, 'loose', { error: { nested: true } }, { error: 'Real reason' }]);
    render(<JobFailures jobId="job-1" failed={1} />);
    expect(await screen.findByText('Real reason')).toBeInTheDocument();
    expect(screen.queryByText(/nested|loose/)).not.toBeInTheDocument();
  });

  it('says so when the reasons cannot be loaded', async () => {
    vi.mocked(api.getJob).mockRejectedValue(new Error('500'));
    render(<JobFailures jobId="job-1" failed={1} />);
    expect(await screen.findByText(/reasons could not be loaded/)).toBeInTheDocument();
  });
});
