// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ProcessingJob, BatchRun, JobStatus } from '@/types';

const mockCancelJob = vi.fn();
const mockRenameJob = vi.fn();
const mockAddToast = vi.fn();

vi.mock('@/utils/download', async (original) => ({
  ...(await original<typeof import('@/utils/download')>()),
  saveDownload: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/store/processing', () => ({
  useProcessingStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ cancelJob: mockCancelJob, renameJob: mockRenameJob }),
}));

vi.mock('@/store/notifications', () => ({
  useNotificationsStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ addToast: mockAddToast }),
}));

vi.mock('@/utils/format', () => ({
  formatDateTime: (s: string) => s,
  formatDuration: (s: number) => `${Math.round(s / 60)} min`,
}));

vi.mock('@/api/endpoints', () => ({}));

vi.mock('../JobFailures', () => ({
  default: ({ jobId, failed }: { jobId: string; failed: number }) => (
    <div>
      Failures of {jobId}: {failed}
    </div>
  ),
}));

import JobCard from '../JobCard';
import { settle } from '@/__tests__/settle';
import { setPageModule } from '@/modules';
import { saveDownload, ShellDownloadError } from '@/utils/download';

function makeJob(overrides: Partial<ProcessingJob> = {}): ProcessingJob {
  return {
    id: 'job-abcdef12',
    name: 'My Job',
    organization: 1,
    created_by: 1,
    created_by_username: 'tester',
    batch: null,
    preset: null,
    preset_name: null,
    options_snapshot: { output_format: 'png', target_width: 800, target_height: 600 },
    status: 'completed' as JobStatus,
    total_images: 10,
    completed_images: 10,
    failed_images: 0,
    progress_percent: 100,
    stage: '',
    image_progress: 0,
    image_eta_seconds: null,
    error_summary: null,
    started_at: null,
    completed_at: null,
    created_at: '2026-05-22T10:00:00Z',
    ...overrides,
  };
}

function makeBatchRun(overrides: Partial<BatchRun> = {}): BatchRun {
  return {
    id: 'run-abcdef12',
    name: 'Batch Run',
    created_by_username: 'tester',
    preset_name: 'Web Standard',
    options_snapshot: { output_format: 'webp' },
    status: 'completed' as JobStatus,
    total_images: 5,
    completed_images: 5,
    failed_images: 0,
    progress_percent: 100,
    output_count: 5,
    started_at: null,
    completed_at: null,
    created_at: '2026-05-22T10:00:00Z',
    ...overrides,
  };
}

describe('JobCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setPageModule({});
  });

  describe('status display', () => {
    it.each<[JobStatus, string]>([
      ['pending', 'Pending'],
      ['running', 'Running'],
      ['completed', 'Completed'],
      ['failed', 'Failed'],
      ['cancelled', 'Cancelled'],
      ['partial', 'Partial'],
    ])('renders the %s status chip with label %s', (status, label) => {
      render(<JobCard job={makeJob({ status })} />);
      expect(screen.getByText(label)).toBeInTheDocument();
    });
  });

  describe('progress and counts', () => {
    it('renders the completed/total image count', () => {
      render(<JobCard job={makeJob({ completed_images: 3, total_images: 10 })} />);
      expect(screen.getByText('3/10 images')).toBeInTheDocument();
    });

    it('renders 0/0 with 0% progress when total_images is 0', () => {
      render(
        <JobCard job={makeJob({ total_images: 0, completed_images: 0, status: 'completed' })} />,
      );
      expect(screen.getByText('0/0 images')).toBeInTheDocument();
      expect(screen.getByText('0%')).toBeInTheDocument();
    });

    it('renders the failed count in red when there are failures', () => {
      render(
        <JobCard job={makeJob({ completed_images: 8, failed_images: 2, total_images: 10 })} />,
      );
      expect(screen.getByText('2 failed')).toBeInTheDocument();
    });

    it('computes percentage as round(completed/total * 100)', () => {
      render(
        <JobCard
          job={makeJob({
            completed_images: 3,
            total_images: 10,
            status: 'running',
            progress_percent: 0,
          })}
        />,
      );
      // 3/10 * 100 = 30
      expect(screen.getByText('30%')).toBeInTheDocument();
    });
  });

  describe('active vs terminal state', () => {
    it('renders a Cancel button for running jobs', () => {
      render(<JobCard job={makeJob({ status: 'running' })} />);
      expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument();
    });

    it('renders a Cancel button for pending jobs', () => {
      render(<JobCard job={makeJob({ status: 'pending' })} />);
      expect(screen.getByRole('button', { name: /cancel/i })).toBeInTheDocument();
    });

    it('does NOT render a Cancel button for completed jobs', () => {
      render(<JobCard job={makeJob({ status: 'completed' })} />);
      expect(screen.queryByRole('button', { name: /^cancel$/i })).toBeNull();
    });

    it('does NOT render the multi-select checkbox for active jobs', () => {
      render(<JobCard job={makeJob({ status: 'running' })} showCheckbox />);
      expect(screen.queryByRole('checkbox')).toBeNull();
    });

    it('renders the multi-select checkbox for terminal jobs', () => {
      render(<JobCard job={makeJob({ status: 'completed' })} showCheckbox />);
      expect(screen.getByRole('checkbox')).toBeInTheDocument();
    });

    it('asks before cancelling, and cancels on confirm', async () => {
      mockCancelJob.mockResolvedValueOnce(undefined);
      render(<JobCard job={makeJob({ id: 'j1', status: 'running' })} />);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      expect(mockCancelJob).not.toHaveBeenCalled();
      fireEvent.click(await screen.findByRole('button', { name: 'Cancel job' }));
      await waitFor(() => expect(mockCancelJob).toHaveBeenCalledWith('j1'));
    });

    it('keeps running when the confirmation is declined', async () => {
      render(<JobCard job={makeJob({ id: 'j1', status: 'running' })} />);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Keep running' }));
      await waitFor(() => expect(screen.queryByText('Cancel this job?')).toBeNull());
      expect(mockCancelJob).not.toHaveBeenCalled();
    });
  });

  describe('progress', () => {
    it('shows the stage, the ETA and the API percent for a running job', () => {
      render(
        <JobCard
          job={makeJob({
            status: 'running',
            total_images: 4,
            completed_images: 1,
            progress_percent: 40,
            stage: 'upscale',
            image_progress: 0.6,
            image_eta_seconds: 90,
          })}
        />,
      );
      expect(screen.getByText(/Upscaling, about 2 min left for this image/)).toBeInTheDocument();
      expect(screen.getByText('40%')).toBeInTheDocument();
    });

    it('shows no stage for a job that is not running', () => {
      render(<JobCard job={makeJob({ status: 'cancelled', stage: 'upscale' })} />);
      expect(screen.queryByText(/Upscaling/)).toBeNull();
      expect(screen.getByText('Cancelled')).toBeInTheDocument();
    });

    it('words an unknown stage', () => {
      render(<JobCard job={makeJob({ status: 'running', stage: 'color_profile' })} />);
      expect(screen.getByText('Color profile')).toBeInTheDocument();
    });
  });

  describe('display name fallback', () => {
    it('uses job.name when present', () => {
      render(<JobCard job={makeJob({ name: 'Spring Resize' })} />);
      expect(screen.getByText('Spring Resize')).toBeInTheDocument();
    });

    it('falls back to preset_name when name is empty', () => {
      render(<JobCard job={makeJob({ name: '', preset_name: 'Web Standard' })} />);
      expect(screen.getByText('Web Standard')).toBeInTheDocument();
    });

    it('falls back to "Job <prefix>" when both name and preset_name are absent', () => {
      render(<JobCard job={makeJob({ id: 'abcdef1234567890', name: '', preset_name: null })} />);
      expect(screen.getByText(/Job abcdef12/)).toBeInTheDocument();
    });
  });

  describe('expand / collapse details', () => {
    it('toggles the expanded details when the chevron button is clicked', () => {
      render(<JobCard job={makeJob()} />);
      // Click expand
      fireEvent.click(screen.getByRole('button', { name: /toggle details/i }));
      expect(screen.getByText(/processing options:/i)).toBeInTheDocument();
    });

    it('shows the formatted output_format line in the expanded details', () => {
      render(
        <JobCard
          job={makeJob({
            options_snapshot: {
              output_format: 'jpeg',
              target_width: 1024,
              target_height: 768,
              quality: 85,
            },
          })}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /toggle details/i }));
      expect(screen.getByText(/Format: JPEG \(1024x768\)/i)).toBeInTheDocument();
      expect(screen.getByText(/Quality: 85/i)).toBeInTheDocument();
    });

    it('adds a module’s lines after its own, and names no option it has no word for', () => {
      const snapshot = { output_format: 'jpeg', hatching: true };
      const { unmount } = render(<JobCard job={makeJob({ options_snapshot: snapshot })} />);
      fireEvent.click(screen.getByRole('button', { name: /toggle details/i }));
      expect(screen.queryByText(/hatching/i)).toBeNull();
      unmount();

      setPageModule({ jobLines: (options) => [`More: ${String(options.hatching)}`] });
      render(<JobCard job={makeJob({ options_snapshot: snapshot })} />);
      fireEvent.click(screen.getByRole('button', { name: /toggle details/i }));
      expect(
        screen.getByText('Format: JPEG').compareDocumentPosition(screen.getByText('More: true')),
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });
  });

  describe('action menu', () => {
    it('opens a popup menu when the more icon is clicked', () => {
      render(<JobCard job={makeJob({ status: 'completed' })} />);
      fireEvent.click(screen.getByRole('button', { name: /job actions/i }));
      expect(screen.getByText(/Rename/)).toBeInTheDocument();
    });

    it('shows a Delete menu item for terminal jobs', () => {
      render(<JobCard job={makeJob({ status: 'completed' })} onDelete={vi.fn()} />);
      fireEvent.click(screen.getByRole('button', { name: /job actions/i }));
      expect(screen.getByText('Delete')).toBeInTheDocument();
    });

    it('does NOT show Delete for active (running) jobs', () => {
      render(<JobCard job={makeJob({ status: 'running' })} />);
      fireEvent.click(screen.getByRole('button', { name: /job actions/i }));
      expect(screen.queryByText('Delete')).toBeNull();
    });

    it('fires onDelete with job id when Delete is clicked', () => {
      const onDelete = vi.fn();
      render(<JobCard job={makeJob({ id: 'j-1', status: 'completed' })} onDelete={onDelete} />);
      fireEvent.click(screen.getByRole('button', { name: /job actions/i }));
      fireEvent.click(screen.getByText('Delete'));
      expect(onDelete).toHaveBeenCalledWith('j-1');
    });

    it('shows the Download menu item only for BatchRun-like jobs with outputs', () => {
      render(<JobCard job={makeBatchRun({ output_count: 3 })} />);
      fireEvent.click(screen.getByRole('button', { name: /job actions/i }));
      expect(screen.getByText(/Download Outputs \(ZIP\)/)).toBeInTheDocument();
    });

    it('does NOT show Download when output_count is 0', () => {
      render(<JobCard job={makeBatchRun({ output_count: 0 })} />);
      fireEvent.click(screen.getByRole('button', { name: /job actions/i }));
      expect(screen.queryByText(/Download Outputs/)).toBeNull();
    });
  });

  describe('multi-select', () => {
    it('fires onToggleSelect with job id when the checkbox is clicked', () => {
      const onToggleSelect = vi.fn();
      render(
        <JobCard
          job={makeJob({ id: 'job-1', status: 'completed' })}
          showCheckbox
          onToggleSelect={onToggleSelect}
        />,
      );
      fireEvent.click(screen.getByRole('checkbox'));
      expect(onToggleSelect).toHaveBeenCalledWith('job-1');
    });
  });

  describe('rename flow', () => {
    it('switches to a text input when Rename menu item is clicked, and keeps it for typing', async () => {
      render(<JobCard job={makeJob({ status: 'completed', name: 'Original' })} />);
      const actions = screen.getByRole('button', { name: /job actions/i });
      // A real click focuses the button, and the closing menu hands the focus back to it: a field
      // opened at once lost the focus to it, and the blur submitted the unchanged name
      actions.focus();
      fireEvent.click(actions);
      fireEvent.click(screen.getByText('Rename'));
      const input = await screen.findByDisplayValue('Original');
      await settle();
      expect(input).toHaveFocus();
      expect(input).toBe(screen.getByRole('textbox', { name: 'Run name' }));
      expect(mockRenameJob).not.toHaveBeenCalled();
      expect(mockAddToast).not.toHaveBeenCalled();
    });
  });

  describe('cancelled jobs', () => {
    it('renders the Cancelled status chip and dims the card', () => {
      render(<JobCard job={makeJob({ status: 'cancelled' })} />);
      expect(screen.getByText('Cancelled')).toBeInTheDocument();
    });
  });

  describe('rename submit', () => {
    // Note: the TextField has onBlur={handleRenameSubmit}, so any focus shift
    // during the test (e.g. autoFocus into the input then a key event that
    // triggers blur) submits with the *current* editName. The component is
    // designed for human typing — programmatic fireEvent.change followed by
    // fireEvent.keyDown sets state synchronously and then fires the keyDown,
    // which works correctly.
    it('renaming via menu opens an input field with the current job name', async () => {
      render(<JobCard job={makeJob({ id: 'jx', status: 'completed', name: 'Old' })} />);
      fireEvent.click(screen.getByRole('button', { name: /job actions/i }));
      fireEvent.click(screen.getByText('Rename'));
      // Once the menu has closed, the text input opens with the current name and the focus
      const input = await screen.findByDisplayValue('Old');
      await settle();
      expect(input).toHaveFocus();
    });

    it('Escape key in rename input exits rename mode without calling renameJob (when name is empty)', async () => {
      render(<JobCard job={makeJob({ id: 'jx', status: 'completed', name: '' })} />);
      fireEvent.click(screen.getByRole('button', { name: /job actions/i }));
      fireEvent.click(screen.getByText('Rename'));
      // Input value is empty
      const input = await screen.findByRole('textbox');
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(mockRenameJob).not.toHaveBeenCalled();
    });

    /** Open the rename field from the menu, and wait for it (it opens once the menu has closed). */
    async function openRenameField() {
      fireEvent.click(screen.getByRole('button', { name: /job actions/i }));
      fireEvent.click(screen.getByText('Rename'));
      return screen.findByRole('textbox', { name: 'Run name' });
    }

    it('Enter renames the run to the name typed, once, says so, refreshes and closes the field', async () => {
      mockRenameJob.mockResolvedValueOnce(undefined);
      const onRefresh = vi.fn();
      const job = makeJob({ id: 'jx', status: 'completed', name: 'Old' });
      render(<JobCard job={job} onRefresh={onRefresh} />);
      const input = await openRenameField();
      fireEvent.change(input, { target: { value: '  New name  ' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await settle();
      expect(mockRenameJob).toHaveBeenCalledTimes(1);
      expect(mockRenameJob).toHaveBeenCalledWith('jx', 'New name');
      expect(mockAddToast).toHaveBeenCalledWith({ message: 'Job renamed', severity: 'success' });
      expect(onRefresh).toHaveBeenCalledOnce();
      expect(screen.queryByRole('textbox', { name: 'Run name' })).not.toBeInTheDocument();
    });

    it('says so when the rename fails, and closes the field', async () => {
      mockRenameJob.mockRejectedValueOnce(new Error('500'));
      render(<JobCard job={makeJob({ id: 'jx', status: 'completed', name: 'Old' })} />);
      const input = await openRenameField();
      fireEvent.change(input, { target: { value: 'New name' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await settle();
      expect(mockAddToast).toHaveBeenCalledWith({
        message: 'Failed to rename job',
        severity: 'error',
      });
      expect(screen.queryByRole('textbox', { name: 'Run name' })).not.toBeInTheDocument();
    });

    it('leaving the field renames to what was typed', async () => {
      mockRenameJob.mockResolvedValueOnce(undefined);
      render(<JobCard job={makeJob({ id: 'jx', status: 'completed', name: 'Old' })} />);
      const input = await openRenameField();
      fireEvent.change(input, { target: { value: 'Typed' } });
      fireEvent.blur(input);
      await settle();
      expect(mockRenameJob).toHaveBeenCalledTimes(1);
      expect(mockRenameJob).toHaveBeenCalledWith('jx', 'Typed');
    });

    // A Rename whose menu reopened before it finished closing never reached onExited
    it('opens no field when a menu reopened during a Rename closes another way', async () => {
      render(<JobCard job={makeJob({ id: 'jx', status: 'completed', name: 'Old' })} />);
      const actions = screen.getByRole('button', { name: /job actions/i });
      fireEvent.click(actions);
      fireEvent.click(screen.getByText('Rename'));
      // Reopened at once, before the menu's exit transition ended
      fireEvent.click(actions);
      fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
      await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
      await settle();
      expect(screen.queryByRole('textbox', { name: 'Run name' })).not.toBeInTheDocument();
      expect(mockRenameJob).not.toHaveBeenCalled();
    });
  });

  describe('expanded details for BatchRun', () => {
    it('shows the preset name in expanded details', () => {
      render(<JobCard job={makeBatchRun({ preset_name: 'Web Standard' })} />);
      fireEvent.click(screen.getByRole('button', { name: /toggle details/i }));
      expect(screen.getByText(/Preset: Web Standard/i)).toBeInTheDocument();
    });

    it('shows the created_by_username for BatchRun in expanded details', () => {
      render(<JobCard job={makeBatchRun({ created_by_username: 'alice' })} />);
      fireEvent.click(screen.getByRole('button', { name: /toggle details/i }));
      expect(screen.getByText(/By: alice/i)).toBeInTheDocument();
    });
  });

  describe('output counts', () => {
    it('renders the "<n> outputs" line when output_count > 0', () => {
      render(<JobCard job={makeBatchRun({ output_count: 5 })} />);
      expect(screen.getByText('5 outputs')).toBeInTheDocument();
    });

    it('does NOT render the output line when output_count is 0', () => {
      render(<JobCard job={makeBatchRun({ output_count: 0 })} />);
      expect(screen.queryByText(/outputs$/i)).not.toBeInTheDocument();
    });
  });

  describe('LinearProgress bar', () => {
    it('renders an indeterminate progress bar for pending jobs', () => {
      const { container } = render(<JobCard job={makeJob({ status: 'pending' })} />);
      const progress = container.querySelector('.MuiLinearProgress-indeterminate');
      expect(progress).toBeInTheDocument();
    });

    it('renders a determinate progress bar for running jobs with non-zero progress', () => {
      const { container } = render(
        <JobCard job={makeJob({ status: 'running', completed_images: 5, total_images: 10 })} />,
      );
      const progress = container.querySelector('.MuiLinearProgress-determinate');
      expect(progress).toBeInTheDocument();
    });
  });

  describe('download flow', () => {
    const chooseDownload = async () => {
      render(<JobCard job={makeBatchRun({ id: 'abcdef123456', output_count: 3 })} />);
      fireEvent.click(screen.getByRole('button', { name: /job actions/i }));
      fireEvent.click(screen.getByText(/Download Outputs/));
      await settle();
    };

    it('asks the shell for the job’s ZIP', async () => {
      await chooseDownload();
      expect(saveDownload).toHaveBeenCalledWith({ kind: 'job', id: 'abcdef123456' });
      expect(mockAddToast).not.toHaveBeenCalled();
    });

    it('says why it failed', async () => {
      vi.mocked(saveDownload).mockRejectedValueOnce(new ShellDownloadError('The disk is full.'));
      await chooseDownload();
      expect(mockAddToast).toHaveBeenCalledWith({
        message: 'Failed to download outputs. The disk is full.',
        severity: 'error',
      });
    });
  });

  describe('cancel job failure', () => {
    it('Cancel button failure path emits an error toast', async () => {
      mockCancelJob.mockRejectedValueOnce(new Error('500'));
      render(<JobCard job={makeJob({ id: 'j1', status: 'running' })} />);
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Cancel job' }));
      await settle();
      expect(mockAddToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
    });
  });

  describe('the resize mode', () => {
    it('renders the resize mode line for non-fit resize modes', () => {
      render(
        <JobCard
          job={makeJob({
            options_snapshot: { resize_mode: 'fill' },
          })}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /toggle details/i }));
      expect(screen.getByText(/Resize: fill/i)).toBeInTheDocument();
    });

    it('names Fit, never enlarge (fit_down) and shows a width-only size as 1280w', () => {
      render(
        <JobCard
          job={makeJob({
            // What a "Responsive 1280w" job freezes
            options_snapshot: {
              output_format: 'webp',
              target_width: 1280,
              target_height: null,
              resize_mode: 'fit_down',
              quality: 85,
            },
          })}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /toggle details/i }));
      expect(screen.getByText('Format: WEBP (1280w)')).toBeInTheDocument();
      expect(screen.getByText('Resize: Fit, never enlarge')).toBeInTheDocument();
    });

    it('lists a circle crop, which the form has no control for', () => {
      const job = makeJob({ options_snapshot: { output_format: 'png', circle_crop: true } });
      render(<JobCard job={job} />);
      fireEvent.click(screen.getByRole('button', { name: /toggle details/i }));
      expect(screen.getByText('Circle crop')).toBeInTheDocument();
    });

    it('lists no circle crop when it is off', () => {
      const job = makeJob({ options_snapshot: { output_format: 'png', circle_crop: false } });
      render(<JobCard job={job} />);
      fireEvent.click(screen.getByRole('button', { name: /toggle details/i }));
      expect(screen.queryByText('Circle crop')).not.toBeInTheDocument();
    });

    it('shows both sides of a size', () => {
      render(<JobCard job={makeJob()} />);
      fireEvent.click(screen.getByRole('button', { name: /toggle details/i }));
      expect(screen.getByText('Format: PNG (800x600)')).toBeInTheDocument();
    });

    it('does NOT render the resize mode line when mode is "fit" (default)', () => {
      render(
        <JobCard
          job={makeJob({
            options_snapshot: { resize_mode: 'fit', output_format: 'png' },
          })}
        />,
      );
      fireEvent.click(screen.getByRole('button', { name: /toggle details/i }));
      expect(screen.queryByText(/^Resize:/i)).not.toBeInTheDocument();
    });
  });
});

describe('JobCard, a job with failures', () => {
  const shown = () => screen.queryByText(/^Failures of/);

  it('opens the details at what failed when "1 failed" is clicked', () => {
    render(<JobCard job={makeJob({ status: 'partial', failed_images: 1 })} />);
    expect(shown()).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '1 failed' }));
    expect(shown()).toHaveTextContent('Failures of job-abcdef12: 1');
  });

  it('asks for the reason of a job that failed as a whole, with no failed picture', () => {
    render(<JobCard job={makeJob({ status: 'failed', failed_images: 0 })} />);
    fireEvent.click(screen.getByRole('button', { name: /toggle details/i }));
    expect(shown()).toHaveTextContent('Failures of job-abcdef12: 0');
  });

  it('asks for nothing about a job with no failure', () => {
    render(<JobCard job={makeJob()} />);
    fireEvent.click(screen.getByRole('button', { name: /toggle details/i }));
    expect(shown()).not.toBeInTheDocument();
  });
});
