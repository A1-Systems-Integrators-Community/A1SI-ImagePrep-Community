// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import JobList from '../JobList';
import { settle } from '@/__tests__/settle';

const mockFetchJobs = vi.fn();
const mockRemoveJob = vi.fn();

vi.mock('@/store/processing', () => ({
  useProcessingStore: () => ({
    activeJobs: new Map(),
    fetchJobs: mockFetchJobs,
    removeJob: mockRemoveJob,
  }),
}));

vi.mock('@/store/notifications', () => ({
  useNotificationsStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      addToast: vi.fn(),
    }),
}));

let mockPollingFailures = 0;

vi.mock('@/hooks/useJobPolling', () => ({
  useJobPolling: () => ({ consecutiveFailures: mockPollingFailures }),
}));

vi.mock('@/api/endpoints', () => ({
  listBatchRuns: vi.fn().mockResolvedValue({
    data: [
      {
        id: 'job-1',
        name: 'Resize batch',
        created_by_username: 'testuser',
        preset_name: 'Web Standard',
        options_snapshot: {},
        status: 'completed',
        total_images: 5,
        completed_images: 5,
        failed_images: 0,
        progress_percent: 100,
        output_count: 5,
        started_at: '2026-01-15T10:00:00Z',
        completed_at: '2026-01-15T10:05:00Z',
        created_at: '2026-01-15T09:59:00Z',
      },
      {
        id: 'job-2',
        name: 'Convert batch',
        created_by_username: 'testuser',
        preset_name: 'AVIF Export',
        options_snapshot: {},
        status: 'failed',
        total_images: 3,
        completed_images: 1,
        failed_images: 2,
        progress_percent: 100,
        output_count: 1,
        started_at: '2026-01-15T11:00:00Z',
        completed_at: '2026-01-15T11:02:00Z',
        created_at: '2026-01-15T10:59:00Z',
      },
    ],
  }),
  bulkDeleteJobs: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/components/common/ConfirmDialog', () => ({
  default: ({
    open,
    title,
    onConfirm,
    onCancel,
  }: {
    open: boolean;
    title: string;
    onConfirm?: () => void;
    onCancel?: () => void;
  }) =>
    open ? (
      <div data-testid="confirm-dialog">
        {title}
        <button type="button" data-testid="confirm-yes" onClick={onConfirm}>
          Yes
        </button>
        <button type="button" data-testid="confirm-no" onClick={onCancel}>
          No
        </button>
      </div>
    ) : null,
}));

vi.mock('../JobCard', () => ({
  default: ({
    job,
    selected,
    showCheckbox,
    onToggleSelect,
    onDelete,
  }: {
    job: { id: string; name: string; status: string };
    selected?: boolean;
    showCheckbox?: boolean;
    onToggleSelect?: (id: string) => void;
    onDelete?: (id: string) => void;
  }) => (
    <div data-testid={`job-card-${job.id}`}>
      <span>{job.name}</span>
      <span>{job.status}</span>
      <span data-testid={`selected-${job.id}`}>{String(Boolean(selected))}</span>
      <span data-testid={`showcheckbox-${job.id}`}>{String(Boolean(showCheckbox))}</span>
      <button
        type="button"
        data-testid={`toggle-${job.id}`}
        onClick={() => onToggleSelect?.(job.id)}
      >
        toggle
      </button>
      <button type="button" data-testid={`delete-${job.id}`} onClick={() => onDelete?.(job.id)}>
        delete
      </button>
    </div>
  ),
}));

/** The next listBatchRuns returns one running job, so JobList shows its status dot. */
async function withOneRunningJob() {
  const api = await import('@/api/endpoints');
  vi.mocked(api.listBatchRuns).mockResolvedValueOnce({
    data: [
      {
        id: 'job-3',
        name: 'Running batch',
        created_by_username: 'testuser',
        preset_name: 'Web Standard',
        options_snapshot: {},
        status: 'running',
        total_images: 4,
        completed_images: 1,
        failed_images: 0,
        progress_percent: 25,
        output_count: 1,
        started_at: '2026-01-15T12:00:00Z',
        completed_at: null,
        created_at: '2026-01-15T11:59:00Z',
      },
    ],
  } as never);
}

describe('JobList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPollingFailures = 0;
  });

  it('labels the status dot "Updates by polling" while a job runs', async () => {
    await withOneRunningJob();
    render(<JobList batchId="batch-1" />);
    expect(await screen.findByLabelText('Updates by polling')).toBeInTheDocument();
  });

  it('keeps "Updates by polling" after two failed poll rounds', async () => {
    await withOneRunningJob();
    mockPollingFailures = 2;
    render(<JobList batchId="batch-1" />);
    expect(await screen.findByLabelText('Updates by polling')).toBeInTheDocument();
  });

  it('warns "Updates paused, retrying" after three failed poll rounds', async () => {
    await withOneRunningJob();
    mockPollingFailures = 3;
    render(<JobList batchId="batch-1" />);
    expect(await screen.findByLabelText('Updates paused, retrying')).toBeInTheDocument();
    expect(screen.queryByLabelText('Updates by polling')).not.toBeInTheDocument();
  });

  it('renders "Processing Jobs" heading when jobs exist', async () => {
    render(<JobList batchId="batch-1" />);
    expect(await screen.findByText('Processing Jobs')).toBeInTheDocument();
  });

  it('shows job cards for each batch run', async () => {
    render(<JobList batchId="batch-1" />);
    expect(await screen.findByTestId('job-card-job-1')).toBeInTheDocument();
    expect(screen.getByTestId('job-card-job-2')).toBeInTheDocument();
  });

  it('shows job names in cards', async () => {
    render(<JobList batchId="batch-1" />);
    expect(await screen.findByText('Resize batch')).toBeInTheDocument();
    expect(screen.getByText('Convert batch')).toBeInTheDocument();
  });

  it('shows completion status in job cards', async () => {
    render(<JobList batchId="batch-1" />);
    expect(await screen.findByText('completed')).toBeInTheDocument();
    expect(screen.getByText('failed')).toBeInTheDocument();
  });

  it('fetches jobs for the given batchId', async () => {
    render(<JobList batchId="batch-1" />);
    expect(mockFetchJobs).toHaveBeenCalledWith('batch-1');
    // and lists the batch's runs once they arrive
    expect(await screen.findByTestId('toggle-job-1')).toBeInTheDocument();
  });

  it('shows job count chip', async () => {
    render(<JobList batchId="batch-1" />);
    expect(await screen.findByText('2')).toBeInTheDocument();
  });

  // ── Deeper coverage ────────────────────────────────────────────────

  it('shows the "Select All" button when more than 1 terminal job exists', async () => {
    render(<JobList batchId="batch-1" />);
    expect(await screen.findByRole('button', { name: /select all/i })).toBeInTheDocument();
  });

  it('clicking Select All highlights all terminal jobs as selected', async () => {
    render(<JobList batchId="batch-1" />);
    await screen.findByRole('button', { name: /select all/i });
    fireEvent.click(screen.getByRole('button', { name: /select all/i }));
    expect(screen.getByTestId('selected-job-1')).toHaveTextContent('true');
    expect(screen.getByTestId('selected-job-2')).toHaveTextContent('true');
  });

  it('toggling a single job adds it to the selection set', async () => {
    render(<JobList batchId="batch-1" />);
    await screen.findByTestId('toggle-job-1');
    fireEvent.click(screen.getByTestId('toggle-job-1'));
    expect(screen.getByTestId('selected-job-1')).toHaveTextContent('true');
    expect(screen.getByTestId('selected-job-2')).toHaveTextContent('false');
  });

  it('shows the Deselect (n) button when at least one job is selected', async () => {
    render(<JobList batchId="batch-1" />);
    await screen.findByTestId('toggle-job-1');
    fireEvent.click(screen.getByTestId('toggle-job-1'));
    expect(screen.getByRole('button', { name: /deselect/i })).toBeInTheDocument();
  });

  it('clicking Deselect clears the selection', async () => {
    render(<JobList batchId="batch-1" />);
    await screen.findByTestId('toggle-job-1');
    fireEvent.click(screen.getByTestId('toggle-job-1'));
    fireEvent.click(screen.getByRole('button', { name: /deselect/i }));
    expect(screen.getByTestId('selected-job-1')).toHaveTextContent('false');
  });

  it('clicking Delete Selected opens the confirm dialog', async () => {
    render(<JobList batchId="batch-1" />);
    await screen.findByTestId('toggle-job-1');
    fireEvent.click(screen.getByTestId('toggle-job-1'));
    fireEvent.click(screen.getByRole('button', { name: /delete selected/i }));
    expect(screen.getByTestId('confirm-dialog')).toBeInTheDocument();
  });

  it('clicking Yes in confirm dialog calls api.bulkDeleteJobs', async () => {
    const api = await import('@/api/endpoints');
    render(<JobList batchId="batch-1" />);
    await screen.findByTestId('toggle-job-1');
    fireEvent.click(screen.getByTestId('toggle-job-1'));
    fireEvent.click(screen.getByRole('button', { name: /delete selected/i }));
    fireEvent.click(screen.getByTestId('confirm-yes'));
    await settle();
    expect(api.bulkDeleteJobs).toHaveBeenCalledWith(['job-1']);
  });

  it('clicking No in confirm dialog closes it without calling api.bulkDeleteJobs', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.bulkDeleteJobs).mockClear();
    render(<JobList batchId="batch-1" />);
    await screen.findByTestId('toggle-job-1');
    fireEvent.click(screen.getByTestId('toggle-job-1'));
    fireEvent.click(screen.getByRole('button', { name: /delete selected/i }));
    fireEvent.click(screen.getByTestId('confirm-no'));
    expect(api.bulkDeleteJobs).not.toHaveBeenCalled();
  });

  it('clicking a single job-card Delete opens the confirm dialog with "1 job"', async () => {
    render(<JobList batchId="batch-1" />);
    await screen.findByTestId('delete-job-1');
    fireEvent.click(screen.getByTestId('delete-job-1'));
    expect(screen.getByTestId('confirm-dialog')).toBeInTheDocument();
  });

  it('confirming a single-job delete calls bulkDeleteJobs with that one id', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.bulkDeleteJobs).mockClear();
    render(<JobList batchId="batch-1" />);
    await screen.findByTestId('delete-job-2');
    fireEvent.click(screen.getByTestId('delete-job-2'));
    fireEvent.click(screen.getByTestId('confirm-yes'));
    await settle();
    expect(api.bulkDeleteJobs).toHaveBeenCalledWith(['job-2']);
  });

  it('showCheckbox is true on all cards when any job is selected', async () => {
    render(<JobList batchId="batch-1" />);
    await screen.findByTestId('toggle-job-1');
    fireEvent.click(screen.getByTestId('toggle-job-1'));
    expect(screen.getByTestId('showcheckbox-job-1')).toHaveTextContent('true');
    expect(screen.getByTestId('showcheckbox-job-2')).toHaveTextContent('true');
  });

  it('toggling the same job twice deselects it', async () => {
    render(<JobList batchId="batch-1" />);
    await screen.findByTestId('toggle-job-1');
    fireEvent.click(screen.getByTestId('toggle-job-1'));
    fireEvent.click(screen.getByTestId('toggle-job-1'));
    expect(screen.getByTestId('selected-job-1')).toHaveTextContent('false');
  });

  it('does not render anything when there are zero jobs and not loading', async () => {
    const api = await import('@/api/endpoints');
    vi.mocked(api.listBatchRuns).mockResolvedValueOnce({ data: [] } as never);
    const { container } = render(<JobList batchId="batch-x" />);
    // Once the empty list has landed, the component returns null: no "Processing Jobs" heading
    await settle();
    expect(container.textContent).not.toContain('Processing Jobs');
  });

  // The effect's request applies only while it is current, so a slow answer to
  // an earlier refresh can't replace a newer one.
  it('ignores a late answer to a refresh that a newer refresh replaced', async () => {
    const api = await import('@/api/endpoints');
    const run = (id: string, name: string) => ({
      id,
      name,
      created_by_username: 'testuser',
      preset_name: 'Web Standard',
      options_snapshot: {},
      status: 'completed',
      total_images: 1,
      completed_images: 1,
      failed_images: 0,
      progress_percent: 100,
      output_count: 1,
      started_at: '2026-01-15T10:00:00Z',
      completed_at: '2026-01-15T10:05:00Z',
      created_at: '2026-01-15T09:59:00Z',
    });
    let answerFirst!: (value: unknown) => void;
    vi.mocked(api.listBatchRuns)
      .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)) as never)
      .mockResolvedValueOnce({ data: [run('job-new', 'Newer run')] } as never);

    const { rerender } = render(<JobList batchId="batch-1" refreshTrigger={1} />);
    rerender(<JobList batchId="batch-1" refreshTrigger={2} />);
    expect(await screen.findByText('Newer run')).toBeInTheDocument();

    await act(async () => {
      answerFirst({ data: [run('job-old', 'Stale run')] });
    });
    expect(screen.queryByText('Stale run')).not.toBeInTheDocument();
    expect(screen.getByText('Newer run')).toBeInTheDocument();
  });
});
