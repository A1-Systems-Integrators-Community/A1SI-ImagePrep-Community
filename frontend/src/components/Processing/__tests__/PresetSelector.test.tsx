// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { PlatformPreset, ProcessingPreset } from '@/types';
import PresetSelector from '../PresetSelector';
import * as api from '@/api/endpoints';
import { useNotificationsStore } from '@/store/notifications';
import { setPageModule } from '@/modules';
import { settle } from '@/__tests__/settle';

const mockLoadPreset = vi.fn();
const mockResetOptions = vi.fn();
const mockFetchPresets = vi.fn();
const mockFetchPlatformPresets = vi.fn();

const RESPONSIVE_ID = '6f1c2a9e-0d4b-4c39-9a57-1f0e8b2d7c11';

/** An entry as GET /platform-presets/ serves it. */
function platformEntry(overrides: Partial<PlatformPreset>): PlatformPreset {
  return {
    name: 'Instagram Profile',
    category: 'profile',
    platform: 'instagram',
    width: 320,
    height: 320,
    aspect_ratio: '1:1',
    resize_mode: 'fill',
    output_format: 'png',
    quality: 90,
    circle_crop: true,
    max_file_bytes: null,
    notes: '',
    source: '',
    preset_id: null,
    ...overrides,
  };
}

const PLATFORM_PRESETS: PlatformPreset[] = [
  // Not seeded yet: no preset_id
  platformEntry({}),
  platformEntry({
    name: 'BlueSky Profile',
    platform: 'bluesky',
    width: 400,
    height: 400,
    output_format: 'jpeg',
    quality: 90,
    circle_crop: false,
    max_file_bytes: 1_000_000,
  }),
  platformEntry({
    name: 'Responsive 1280w',
    category: 'responsive',
    platform: 'web',
    width: 1280,
    height: null,
    aspect_ratio: null,
    resize_mode: 'fit_down',
    output_format: 'webp',
    quality: 85,
    circle_crop: false,
    preset_id: RESPONSIVE_ID,
  }),
];

/** The system preset seeded from "Responsive 1280w", as GET /presets/{id}/ returns it. */
const RESPONSIVE_PRESET = {
  id: RESPONSIVE_ID,
  name: 'Responsive 1280w',
  is_system: true,
  target_width: 1280,
  target_height: null,
  resize_mode: 'fit_down',
  output_format: 'webp',
  quality: 85,
} as Partial<ProcessingPreset>;

const WEB_STANDARD = { id: 'sys-1', name: 'Web Standard', output_format: 'png', quality: 90 };

// What getState() hands the selector when an answer arrives: a new object means a load or an edit
let mockCurrentOptions: object = {};

vi.mock('@/store/processing', () => ({
  useProcessingStore: Object.assign(
    () => ({
      presets: [
        {
          id: 'sys-1',
          name: 'Web Standard',
          is_system: true,
          output_format: 'png',
          quality: 90,
          organization: null,
        },
        {
          id: 'sys-sketch',
          name: 'Pencil Sketch',
          is_system: true,
          output_format: 'jpeg',
          quality: 95,
          organization: null,
        },
        {
          id: 'user-1',
          name: 'My Custom Preset',
          is_system: false,
          output_format: 'jpeg',
          quality: 85,
          organization: 1,
        },
      ],
      platformPresets: PLATFORM_PRESETS,
      loadPreset: mockLoadPreset,
      resetOptions: mockResetOptions,
      fetchPresets: mockFetchPresets,
      fetchPlatformPresets: mockFetchPlatformPresets,
    }),
    { getState: () => ({ currentOptions: mockCurrentOptions }) },
  ),
}));

vi.mock('@/api/endpoints', () => ({
  getPreset: vi.fn(),
}));

function pick(label: string) {
  fireEvent.mouseDown(screen.getByRole('combobox'));
  fireEvent.click(screen.getByText(label));
}

const toasts = () => useNotificationsStore.getState().toasts.map((toast) => toast.message);

describe('PresetSelector', () => {
  beforeEach(() => {
    vi.mocked(api.getPreset).mockReset();
    vi.mocked(api.getPreset).mockResolvedValue({ data: RESPONSIVE_PRESET } as never);
    useNotificationsStore.setState({ toasts: [] });
    mockCurrentOptions = {};
    setPageModule({});
  });

  describe('a system preset', () => {
    const option = (name: RegExp) => screen.getByRole('option', { name });
    const drawRow = () =>
      setPageModule({
        usePresetRows: () => (preset) =>
          preset.id === 'sys-sketch' ? { secondary: 'Drawn by hand', disabled: true } : {},
      });

    it('is there to choose, as the person’s own are', () => {
      render(<PresetSelector />);
      fireEvent.mouseDown(screen.getByRole('combobox'));
      for (const name of [/^Web Standard$/, /^Pencil Sketch$/, /^My Custom Preset$/]) {
        expect(option(name)).not.toHaveAttribute('aria-disabled');
      }
    });

    it('has the second line and the properties a module gives its row', () => {
      drawRow();
      render(<PresetSelector />);
      fireEvent.mouseDown(screen.getByRole('combobox'));
      expect(option(/^Pencil Sketch/)).toHaveAttribute('aria-disabled', 'true');
      expect(option(/^Pencil Sketch/)).toHaveTextContent('Drawn by hand');
      expect(option(/^Web Standard$/)).not.toHaveAttribute('aria-disabled');
    });

    it('is reached by the arrow keys when its row is disabled, for screen-reader users', async () => {
      drawRow();
      render(<PresetSelector />);
      fireEvent.mouseDown(screen.getByRole('combobox'));
      const web = option(/^Web Standard$/);
      act(() => web.focus());
      fireEvent.keyDown(screen.getByRole('listbox'), { key: 'ArrowDown' });
      expect(option(/^Pencil Sketch/)).toHaveFocus();
      // Enter on it, or a click, picks nothing
      fireEvent.keyDown(option(/^Pencil Sketch/), { key: 'Enter' });
      fireEvent.click(option(/^Pencil Sketch/));
      await settle();
      expect(api.getPreset).not.toHaveBeenCalled();
      expect(mockLoadPreset).not.toHaveBeenCalled();
    });
  });

  it('renders dropdown with "Load Preset" label', () => {
    render(<PresetSelector />);
    expect(screen.getByLabelText('Load Preset')).toBeInTheDocument();
  });

  it('fetches presets and platform presets on mount', () => {
    render(<PresetSelector />);
    expect(mockFetchPresets).toHaveBeenCalled();
    expect(mockFetchPlatformPresets).toHaveBeenCalled();
  });

  it('shows system presets category when dropdown is opened', () => {
    render(<PresetSelector />);
    fireEvent.mouseDown(screen.getByRole('combobox'));
    expect(screen.getByText('System Presets')).toBeInTheDocument();
    expect(screen.getByText('Web Standard')).toBeInTheDocument();
  });

  it('shows platform presets category when dropdown is opened', () => {
    render(<PresetSelector />);
    fireEvent.mouseDown(screen.getByRole('combobox'));
    expect(screen.getByText('Instagram')).toBeInTheDocument();
    expect(screen.getByText('Instagram Profile (320x320)')).toBeInTheDocument();
  });

  it('labels a width-only breakpoint with its width, 1280w, not "(1280x)"', () => {
    render(<PresetSelector />);
    fireEvent.mouseDown(screen.getByRole('combobox'));
    expect(screen.getByText('Web')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Responsive 1280w (1280w)' })).toBeInTheDocument();
  });

  it('shows user presets category when dropdown is opened', () => {
    render(<PresetSelector />);
    fireEvent.mouseDown(screen.getByRole('combobox'));
    expect(screen.getByText('My Presets')).toBeInTheDocument();
    expect(screen.getByText('My Custom Preset')).toBeInTheDocument();
  });

  it('shows Custom (start fresh) option', () => {
    render(<PresetSelector />);
    fireEvent.mouseDown(screen.getByRole('combobox'));
    expect(screen.getByText('Custom (start fresh)')).toBeInTheDocument();
  });

  // ── Deeper coverage ────────────────────────────────────────────────

  it('selecting Custom option calls resetOptions', () => {
    render(<PresetSelector />);
    pick('Custom (start fresh)');
    expect(mockResetOptions).toHaveBeenCalled();
  });

  it('a system preset is fetched in full and loaded, to be sent inline', async () => {
    vi.mocked(api.getPreset).mockResolvedValue({ data: WEB_STANDARD } as never);
    render(<PresetSelector />);
    pick('Web Standard');
    expect(api.getPreset).toHaveBeenCalledWith('sys-1');
    await waitFor(() =>
      expect(mockLoadPreset).toHaveBeenCalledWith(WEB_STANDARD, { sendById: false }),
    );
  });

  it('selecting a user preset triggers an API getPreset fetch', () => {
    render(<PresetSelector />);
    pick('My Custom Preset');
    expect(api.getPreset).toHaveBeenCalledWith('user-1');
  });

  it('a platform preset loads the preset seeded from it, by its preset_id, to be sent by id', async () => {
    render(<PresetSelector />);
    pick('Responsive 1280w (1280w)');
    expect(api.getPreset).toHaveBeenCalledWith(RESPONSIVE_ID);
    await waitFor(() =>
      expect(mockLoadPreset).toHaveBeenCalledWith(RESPONSIVE_PRESET, { sendById: true }),
    );
    // Not a PNG at quality 90 built from the size, as the menu used to load
    expect(mockLoadPreset).toHaveBeenCalledOnce();
  });

  it('an entry not seeded yet loads its own size, mode, format, quality and circle crop', () => {
    render(<PresetSelector />);
    pick('Instagram Profile (320x320)');
    expect(api.getPreset).not.toHaveBeenCalled();
    expect(mockLoadPreset).toHaveBeenCalledWith({
      name: 'Instagram Profile',
      target_width: 320,
      target_height: 320,
      resize_mode: 'fill',
      output_format: 'png',
      quality: 90,
      circle_crop: true,
      optimize_file_size: false,
      optimize_target_bytes: null,
    });
  });

  it('an entry not seeded yet meets its upload limit with the size target when lossy', () => {
    render(<PresetSelector />);
    pick('BlueSky Profile (400x400)');
    expect(mockLoadPreset).toHaveBeenCalledWith(
      expect.objectContaining({
        output_format: 'jpeg',
        optimize_file_size: true,
        optimize_target_bytes: 1_000_000,
      }),
    );
  });

  it('applies only the latest pick when an earlier one answers last', async () => {
    let answerFirst: (value: unknown) => void = () => {};
    vi.mocked(api.getPreset)
      .mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)) as never)
      .mockResolvedValueOnce({ data: WEB_STANDARD } as never);
    render(<PresetSelector />);
    pick('Responsive 1280w (1280w)');
    pick('Web Standard');
    await waitFor(() =>
      expect(mockLoadPreset).toHaveBeenCalledWith(WEB_STANDARD, { sendById: false }),
    );

    await act(async () => answerFirst({ data: RESPONSIVE_PRESET }));
    expect(mockLoadPreset).toHaveBeenCalledOnce();
  });

  it('drops a pick whose fetch answers after a load or an edit, and clears the select', async () => {
    let answer: (value: unknown) => void = () => {};
    vi.mocked(api.getPreset).mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve)) as never,
    );
    render(<PresetSelector />);
    pick('Responsive 1280w (1280w)');
    expect(screen.getByRole('combobox')).toHaveTextContent('Responsive 1280w (1280w)');

    // Manage Presets' Load, Reset or an edit while it was fetched: the store holds new options
    mockCurrentOptions = { quality: 70 };
    await act(async () => answer({ data: RESPONSIVE_PRESET }));
    expect(mockLoadPreset).not.toHaveBeenCalled();
    expect(screen.getByRole('combobox')).not.toHaveTextContent('Responsive 1280w');
  });

  it('says so when the preset cannot be fetched, and clears the select', async () => {
    vi.mocked(api.getPreset).mockRejectedValue(new Error('Network Error'));
    render(<PresetSelector />);
    pick('Responsive 1280w (1280w)');
    expect(screen.getByRole('combobox')).toHaveTextContent('Responsive 1280w (1280w)');

    await waitFor(() =>
      expect(screen.getByRole('combobox')).not.toHaveTextContent('Responsive 1280w'),
    );
    expect(toasts()).toEqual(['The preset could not be loaded. Try again.']);
    expect(mockLoadPreset).not.toHaveBeenCalled();
  });
});
