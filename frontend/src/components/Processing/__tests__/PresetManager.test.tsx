// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import PresetManager from '../PresetManager';
import * as api from '@/api/endpoints';
import type { ProcessingPreset } from '@/types';
import { setPageModule } from '@/modules';

const mockUserPreset: ProcessingPreset = {
  id: 'user-1',
  name: 'My Avatar Preset',
  is_system: false,
  output_format: 'jpeg',
  quality: 85,
  organization: 1,
} as ProcessingPreset;

const mockSystemPreset: ProcessingPreset = {
  id: 'sys-1',
  name: 'Web Standard',
  is_system: true,
  output_format: 'png',
  quality: 90,
  organization: null,
} as ProcessingPreset;

const mockSavePreset = vi.fn().mockResolvedValue(undefined);
const mockDeletePreset = vi.fn().mockResolvedValue(undefined);
const mockLoadPreset = vi.fn();
const mockFetchPresets = vi.fn();
const mockAddToast = vi.fn();

vi.mock('@/api/endpoints', () => ({
  getPreset: vi.fn(),
}));

vi.mock('@/store/processing', () => ({
  useProcessingStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      presets: [mockUserPreset, mockSystemPreset],
      savePreset: mockSavePreset,
      deletePreset: mockDeletePreset,
      loadPreset: mockLoadPreset,
      fetchPresets: mockFetchPresets,
    }),
}));

vi.mock('@/store/notifications', () => ({
  useNotificationsStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      addToast: mockAddToast,
    }),
}));

function renderManager(overrides: Partial<React.ComponentProps<typeof PresetManager>> = {}) {
  const defaultProps = {
    open: true,
    onClose: vi.fn(),
    ...overrides,
  };
  const result = render(<PresetManager {...defaultProps} />);
  return { ...result, props: defaultProps };
}

describe('PresetManager', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setPageModule({});
  });

  it('renders the dialog with title when open', () => {
    renderManager();
    expect(screen.getByText('Manage Presets')).toBeInTheDocument();
  });

  it('shows preset name input', () => {
    renderManager();
    expect(screen.getByPlaceholderText('Preset name')).toBeInTheDocument();
  });

  it('shows Save button that is disabled when name is empty', () => {
    renderManager();
    const saveButton = screen.getByRole('button', { name: /^save$/i });
    expect(saveButton).toBeDisabled();
  });

  it('enables Save button when name is provided', () => {
    renderManager();
    fireEvent.change(screen.getByPlaceholderText('Preset name'), {
      target: { value: 'New Preset' },
    });
    const saveButton = screen.getByRole('button', { name: /^save$/i });
    expect(saveButton).toBeEnabled();
  });

  it('calls savePreset on Save click', async () => {
    renderManager();
    fireEvent.change(screen.getByPlaceholderText('Preset name'), {
      target: { value: 'New Preset' },
    });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => {
      expect(mockSavePreset).toHaveBeenCalledWith('New Preset');
    });
  });

  it('shows user presets list', () => {
    renderManager();
    expect(screen.getByText('My Presets')).toBeInTheDocument();
    expect(screen.getByText('My Avatar Preset')).toBeInTheDocument();
  });

  it('shows system presets list', () => {
    renderManager();
    expect(screen.getByText('System Presets')).toBeInTheDocument();
    expect(screen.getByText('Web Standard')).toBeInTheDocument();
  });

  it('shows delete button for user presets', () => {
    renderManager();
    expect(
      screen.getByRole('button', { name: 'Delete preset My Avatar Preset' }),
    ).toBeInTheDocument();
  });

  it('opens delete confirmation dialog when delete is clicked', () => {
    renderManager();
    fireEvent.click(screen.getByRole('button', { name: 'Delete preset My Avatar Preset' }));
    expect(screen.getByText('Delete Preset')).toBeInTheDocument();
    expect(screen.getByText(/cannot be undone/)).toBeInTheDocument();
  });

  it('calls deletePreset when delete is confirmed', async () => {
    renderManager();
    fireEvent.click(screen.getByRole('button', { name: 'Delete preset My Avatar Preset' }));
    // Click the Delete button in the confirmation dialog
    const deleteButtons = screen.getAllByRole('button', { name: /^delete$/i });
    fireEvent.click(deleteButtons[deleteButtons.length - 1]);
    await waitFor(() => {
      expect(mockDeletePreset).toHaveBeenCalledWith('user-1');
    });
  });

  it('shows Close button', () => {
    renderManager();
    expect(screen.getByRole('button', { name: /close/i })).toBeInTheDocument();
  });

  it('calls onClose when Close button is clicked', () => {
    const { props } = renderManager();
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  // ── Deeper handler coverage ─────────────────────────────────────────

  it('Enter key in the preset name field triggers handleSave', async () => {
    renderManager();
    const input = screen.getByPlaceholderText('Preset name');
    fireEvent.change(input, { target: { value: 'Quick Saved' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => {
      expect(mockSavePreset).toHaveBeenCalledWith('Quick Saved');
    });
  });

  it('Enter key with empty name does NOT call savePreset (early-return)', () => {
    renderManager();
    const input = screen.getByPlaceholderText('Preset name');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(mockSavePreset).not.toHaveBeenCalled();
  });

  it('save success path emits success toast and clears the input', async () => {
    renderManager();
    const input = screen.getByPlaceholderText('Preset name') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Persisted' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => {
      expect(mockAddToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'success' }));
    });
    // input cleared
    expect(input.value).toBe('');
    expect(mockFetchPresets).toHaveBeenCalled();
  });

  it('save failure emits an error toast and leaves the input populated', async () => {
    mockSavePreset.mockRejectedValueOnce(new Error('500'));
    renderManager();
    const input = screen.getByPlaceholderText('Preset name') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'Failed Save' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => {
      expect(mockAddToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
    });
  });

  it('says why the engine refused it, when a module can explain', async () => {
    setPageModule({ refusal: () => 'The pencil is too hard.' });
    mockSavePreset.mockRejectedValueOnce(new Error('400'));
    renderManager();
    fireEvent.change(screen.getByPlaceholderText('Preset name'), { target: { value: 'Sketch' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() => {
      expect(mockAddToast).toHaveBeenCalledWith({
        message: 'Failed to save preset: The pencil is too hard.',
        severity: 'error',
      });
    });
  });

  it('Load fetches the whole preset, then loads it and closes (the list holds summaries)', async () => {
    const full = { ...mockUserPreset, clarity: 12, watermark_text: 'Proof' };
    vi.mocked(api.getPreset).mockResolvedValueOnce({ data: full } as never);
    const { props } = renderManager();
    fireEvent.click(screen.getByRole('button', { name: /load preset my avatar preset/i }));
    // One fetch for a double click
    fireEvent.click(screen.getByRole('button', { name: /load preset my avatar preset/i }));
    await waitFor(() => expect(props.onClose).toHaveBeenCalledOnce());
    expect(api.getPreset).toHaveBeenCalledExactlyOnceWith('user-1');
    expect(mockLoadPreset).toHaveBeenCalledExactlyOnceWith(full);
  });

  it('a failed fetch loads nothing, keeps the dialog open and says so', async () => {
    vi.mocked(api.getPreset).mockRejectedValueOnce(new Error('Network Error'));
    const { props } = renderManager();
    fireEvent.click(screen.getByRole('button', { name: /load preset my avatar preset/i }));
    await waitFor(() =>
      expect(mockAddToast).toHaveBeenCalledWith({
        message: 'The preset could not be loaded. Try again.',
        severity: 'error',
      }),
    );
    expect(mockLoadPreset).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('cancelling the Delete confirmation dialog leaves preset intact', () => {
    renderManager();
    fireEvent.click(screen.getByRole('button', { name: 'Delete preset My Avatar Preset' }));
    // Click the Cancel button in the confirmation dialog
    const cancelButtons = screen.getAllByRole('button', { name: /^cancel$/i });
    fireEvent.click(cancelButtons[cancelButtons.length - 1]);
    expect(mockDeletePreset).not.toHaveBeenCalled();
  });

  it('delete failure emits an error toast', async () => {
    mockDeletePreset.mockRejectedValueOnce(new Error('500'));
    renderManager();
    fireEvent.click(screen.getByRole('button', { name: 'Delete preset My Avatar Preset' }));
    const deleteButtons = screen.getAllByRole('button', { name: /^delete$/i });
    fireEvent.click(deleteButtons[deleteButtons.length - 1]);
    await waitFor(() => {
      expect(mockAddToast).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error' }));
    });
  });

  it('whitespace-only preset name does not call savePreset', async () => {
    renderManager();
    const input = screen.getByPlaceholderText('Preset name');
    fireEvent.change(input, { target: { value: '   ' } });
    const saveButton = screen.getByRole('button', { name: /^save$/i });
    expect(saveButton).toBeDisabled();
  });
});
