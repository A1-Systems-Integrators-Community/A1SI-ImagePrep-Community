// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The options form's schema, against the real editor, panel and processing store; only the API is
 * stubbed. Each field shows its message as it is edited; Process All and Save as Preset run the
 * whole schema, open the section of a field that fails and focus it, and send nothing; the schema
 * refuses what the API refuses (parse_aspect_ratio, validate_option_combinations, the ranges).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createRef } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/api/endpoints', () => ({
  listPresets: vi.fn(() => Promise.resolve({ data: [] })),
  listPlatformPresets: vi.fn(() => Promise.resolve({ data: [] })),
  getPreset: vi.fn(),
  createPreset: vi.fn(),
  deletePreset: vi.fn(),
  createJob: vi.fn(() => Promise.resolve({ data: { id: 'job-1', status: 'pending' } })),
}));

import * as api from '@/api/endpoints';
import { defaultOptions, useProcessingStore } from '@/store/processing';
import { useNotificationsStore } from '@/store/notifications';
import type { OutputFormat, ProcessingOptions, ProcessingPreset } from '@/types';
import OptionSetEditor, { type OptionSetEditorHandle } from '../OptionSetEditor';
import BatchProcessingPanel from '../BatchProcessingPanel';

const WHOLE_8192 = 'Use a whole number from 1 to 8192';
const RATIO_REQUIRED = 'Enter a ratio, e.g. 16:9';
const RATIO_FORMAT = 'Use W:H, e.g. 16:9';
const RATIO_POSITIVE = 'Both numbers must be at least 1';
const RATIO_HINT = 'Largest centered crop with this ratio';

function startWith(options: Partial<ProcessingOptions>) {
  useProcessingStore.setState({ currentOptions: { ...defaultOptions(), ...options } });
}

function renderEditor() {
  const editor = createRef<OptionSetEditorHandle>();
  render(<OptionSetEditor ref={editor} />);
  return editor;
}

async function validate(editor: { current: OptionSetEditorHandle | null }) {
  let valid: boolean | undefined;
  await act(async () => {
    valid = await editor.current?.validate();
  });
  return valid;
}

async function chooseCropMode(name: 'None' | 'Aspect Ratio') {
  fireEvent.mouseDown(screen.getByLabelText('Crop Mode'));
  fireEvent.click(await screen.findByRole('option', { name }));
}

const cropRatio = () => screen.findByLabelText(/^crop ratio/i);
const section = (name: RegExp) => screen.getByRole('button', { name });
const toasts = () => useNotificationsStore.getState().toasts.map((toast) => toast.message);

// An output_format the form refuses and has no control for, as a preset can bring it in
const UNSENDABLE_FORMAT = 'jpg' as string as OutputFormat;

beforeEach(() => {
  useProcessingStore.getState().reset();
  useNotificationsStore.setState({ toasts: [] });
});

describe('OptionSetEditor validation', () => {
  it.each([
    { label: 'Width', open: null, bad: '0', message: WHOLE_8192, good: '640', hint: null },
    { label: 'Height', open: null, bad: '1.5', message: WHOLE_8192, good: '480', hint: null },
    {
      label: /arbitrary rotation/i,
      open: 'Orientation & Geometry',
      bad: '400',
      message: 'Use -360 to 360 degrees',
      good: '45',
      hint: 'Positive = counter-clockwise',
    },
    {
      label: /border width/i,
      open: 'Watermark & Canvas',
      bad: '501',
      message: 'Use a whole number from 0 to 500',
      good: '20',
      hint: null,
    },
    {
      label: /dpi/i,
      open: 'Watermark & Canvas',
      bad: '0',
      message: 'Use a whole number from 1 to 4800',
      good: '300',
      hint: 'Metadata only — does not resample pixels',
    },
  ])(
    'shows the $label message as it is edited, and drops it once valid',
    async ({ label, open, bad, message, good, hint }) => {
      renderEditor();
      if (open) fireEvent.click(screen.getByText(open));
      const input = screen.getByLabelText(label);
      expect(input).toHaveAttribute('aria-invalid', 'false');

      fireEvent.change(input, { target: { value: bad } });
      await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'));
      expect(input).toHaveAccessibleDescription(message);

      fireEvent.change(input, { target: { value: good } });
      await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'false'));
      if (hint) expect(input).toHaveAccessibleDescription(hint);
      else expect(input).not.toHaveAccessibleDescription();
    },
  );

  it('takes a DPI up to 4800, as both APIs do', async () => {
    renderEditor();
    fireEvent.click(screen.getByText('Watermark & Canvas'));
    const dpi = screen.getByLabelText(/dpi/i);

    fireEvent.change(dpi, { target: { value: '4801' } });
    await waitFor(() => expect(dpi).toHaveAttribute('aria-invalid', 'true'));
    expect(dpi).toHaveAccessibleDescription('Use a whole number from 1 to 4800');

    fireEvent.change(dpi, { target: { value: '2400' } });
    await waitFor(() => expect(dpi).toHaveAttribute('aria-invalid', 'false'));
    expect(dpi).toHaveAccessibleDescription('Metadata only — does not resample pixels');
    expect(useProcessingStore.getState().currentOptions.dpi).toBe(2400);
  });

  it('asks for a ratio once Aspect Ratio is chosen, and typing 1:1 brings the hint back', async () => {
    renderEditor();
    await chooseCropMode('Aspect Ratio');
    const ratio = await cropRatio();
    await waitFor(() => expect(ratio).toHaveAttribute('aria-invalid', 'true'));
    expect(ratio).toHaveAccessibleDescription(RATIO_REQUIRED);

    fireEvent.change(ratio, { target: { value: '1:1' } });
    await waitFor(() => expect(ratio).toHaveAttribute('aria-invalid', 'false'));
    expect(ratio).toHaveAccessibleDescription(RATIO_HINT);
  });

  it.each([
    ['16x9', RATIO_FORMAT],
    ['0:5', RATIO_POSITIVE],
    ['16:0', RATIO_POSITIVE],
    ['12345:1', RATIO_FORMAT],
    ['   ', RATIO_REQUIRED],
  ])('refuses the crop ratio "%s" as the API does: %s', async (value, message) => {
    startWith({ crop_mode: 'aspect_ratio', crop_aspect_ratio: '16:9' });
    renderEditor();
    const ratio = await cropRatio();
    fireEvent.change(ratio, { target: { value } });
    await waitFor(() => expect(ratio).toHaveAccessibleDescription(message));
    expect(ratio).toHaveAttribute('aria-invalid', 'true');
  });

  it('accepts a ratio with spaces around it, which the API strips', async () => {
    startWith({ crop_mode: 'aspect_ratio', crop_aspect_ratio: ' 4:3 ' });
    const editor = renderEditor();
    expect(await validate(editor)).toBe(true);
    expect(await cropRatio()).toHaveAccessibleDescription(RATIO_HINT);
  });

  it('asks for a target size once Optimize File Size is on, in bytes the API takes', async () => {
    renderEditor();
    fireEvent.click(screen.getByText('Advanced Operations'));
    fireEvent.click(screen.getByText('Optimize File Size'));
    const size = await screen.findByLabelText(/target size \(kb\)/i);
    await waitFor(() => expect(size).toHaveAccessibleDescription('Enter a target size'));

    fireEvent.change(size, { target: { value: '0.5' } });
    await waitFor(() => expect(size).toHaveAccessibleDescription('Use 1 to 48,828 KB'));
    fireEvent.change(size, { target: { value: '48829' } });
    await waitFor(() => expect(size).toHaveAttribute('aria-invalid', 'true'));
    expect(size).toHaveAccessibleDescription('Use 1 to 48,828 KB');

    // 1.5 KB reads back as typed (it used to show 2) and goes out as whole bytes
    fireEvent.change(size, { target: { value: '1.5' } });
    await waitFor(() => expect(size).toHaveAccessibleDescription('JPEG, WebP and AVIF'));
    expect(size).toHaveValue(1.5);
    expect(useProcessingStore.getState().currentOptions.optimize_target_bytes).toBe(1536);
  });

  it('validate() opens the section of an option nobody touched, shows its message and focuses it', async () => {
    // A value only a check finds: from a preset, never typed here
    startWith({ dpi: 5000 });
    const editor = renderEditor();
    const canvas = section(/Watermark & Canvas/);
    const dpi = screen.getByLabelText(/dpi/i);
    expect(canvas).toHaveAttribute('aria-expanded', 'false');
    expect(dpi).toHaveAttribute('aria-invalid', 'false');

    expect(await validate(editor)).toBe(false);
    expect(canvas).toHaveAttribute('aria-expanded', 'true');
    expect(dpi).toHaveAttribute('aria-invalid', 'true');
    expect(dpi).toHaveAccessibleDescription('Use a whole number from 1 to 4800');
    await waitFor(() => expect(dpi).toHaveFocus());
  });

  it('validate() reopens a section the user closed and focuses the first invalid field', async () => {
    startWith({ target_width: 0, border_width: 900 });
    const editor = renderEditor();
    const output = section(/Output Format & Size/);
    fireEvent.click(output);
    expect(output).toHaveAttribute('aria-expanded', 'false');

    expect(await validate(editor)).toBe(false);
    expect(output).toHaveAttribute('aria-expanded', 'true');
    expect(section(/Watermark & Canvas/)).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText(/border width/i)).toHaveAccessibleDescription(
      'Use a whole number from 0 to 500',
    );
    await waitFor(() => expect(screen.getByLabelText('Width')).toHaveFocus());
  });

  it('validate() focuses the field with a message and names in a toast the options without one', async () => {
    // From presets: a grain size saved before its bound (no control shows it), a DPI past the field's
    startWith({ film_grain: true, film_grain_size: 9, dpi: 5000 });
    const editor = renderEditor();

    expect(await validate(editor)).toBe(false);
    await waitFor(() => expect(screen.getByLabelText(/dpi/i)).toHaveFocus());
    expect(toasts()).toEqual([
      'Film Grain Size holds a value that can’t be sent. Pick another preset, or Reset the options.',
    ]);
  });

  it.each([
    // Neither field renders while its switch is off, so focusing it would show nothing
    ['Crop Ratio', { crop_mode: null, crop_aspect_ratio: 5 as unknown as string }],
    [
      'Target Size',
      { optimize_file_size: false, optimize_target_bytes: '2048' as unknown as number },
    ],
  ])(
    'validate() names %s in a toast when it fails while its switch is off',
    async (label, options) => {
      startWith(options);
      const editor = renderEditor();

      expect(await validate(editor)).toBe(false);
      expect(toasts()).toEqual([
        `${label} holds a value that can’t be sent. Pick another preset, or Reset the options.`,
      ]);
    },
  );

  it('validate() names the same options once, however often it runs, and again once dismissed', async () => {
    startWith({ film_grain: true, film_grain_size: 9 });
    const editor = renderEditor();
    const message =
      'Film Grain Size holds a value that can’t be sent. Pick another preset, or Reset the options.';

    for (let click = 0; click < 3; click += 1) expect(await validate(editor)).toBe(false);
    expect(toasts()).toEqual([message]);

    const [shown] = useNotificationsStore.getState().toasts;
    act(() => useNotificationsStore.getState().dismissToast(shown.id));
    expect(await validate(editor)).toBe(false);
    expect(toasts()).toEqual([message]);
  });

  it('validate() passes Fit, never enlarge with a width alone, as the responsive breakpoints load', async () => {
    startWith({ resize_mode: 'fit_down', target_width: 1280, target_height: null });
    const editor = renderEditor();
    expect(await validate(editor)).toBe(true);
    expect(toasts()).toEqual([]);
  });

  it('validate() passes what the API accepts, even beyond a slider, and what a step that is off leaves out', async () => {
    startWith({
      // a preset made through the API may hold these; no slider can show or fix them
      brightness: 150,
      gamma: 20,
      sharpen_threshold: 300,
      watermark_opacity: 2,
      // neither is sent while its step is off
      crop_mode: null,
      crop_aspect_ratio: '16x9',
      optimize_file_size: false,
      optimize_target_bytes: 512,
    });
    const editor = renderEditor();
    expect(await validate(editor)).toBe(true);
  });

  it('Save as Preset opens the dialog only for valid options', async () => {
    startWith({ crop_mode: 'aspect_ratio', crop_aspect_ratio: '0:5' });
    renderEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Save as Preset' }));
    const ratio = await cropRatio();
    await waitFor(() => expect(ratio).toHaveAccessibleDescription(RATIO_POSITIVE));
    await waitFor(() => expect(ratio).toHaveFocus());
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.change(ratio, { target: { value: '5:4' } });
    await waitFor(() => expect(ratio).toHaveAttribute('aria-invalid', 'false'));
    fireEvent.click(screen.getByRole('button', { name: 'Save as Preset' }));
    expect(await screen.findByRole('dialog', { name: 'Manage Presets' })).toBeInTheDocument();
  });
});

describe('Process All', () => {
  // As BatchDetail does: the store's options go out with the batch
  const onProcessAll = vi.fn(async () => {
    await useProcessingStore.getState().submitJob({ batch_id: 'batch-1' });
  });

  function renderPanel() {
    render(
      <BatchProcessingPanel
        imageCount={2}
        isSubmitting={false}
        hasActiveJob={false}
        onProcessAll={onProcessAll}
      />,
    );
  }

  const processAll = () => screen.getByRole('button', { name: 'Process All (2 images)' });

  // These start from the store's options rather than the Crop Mode menu, which the editor's own
  // cases above go through: each MUI menu costs seconds here, and the 20 s timeout holds for all.

  it('with 16x9 typed, shows the message, focuses the field and sends nothing', async () => {
    startWith({ crop_mode: 'aspect_ratio', crop_aspect_ratio: '4:3' });
    renderPanel();
    const ratio = await cropRatio();
    fireEvent.change(ratio, { target: { value: '16x9' } });
    fireEvent.click(processAll());

    await waitFor(() => expect(ratio).toHaveFocus());
    expect(ratio).toHaveAttribute('aria-invalid', 'true');
    expect(ratio).toHaveAccessibleDescription(RATIO_FORMAT);
    expect(onProcessAll).not.toHaveBeenCalled();
    expect(api.createJob).not.toHaveBeenCalled();
    // The button keeps its label and stays on
    expect(processAll()).toBeEnabled();
  });

  it.each([
    ['0:5', RATIO_POSITIVE],
    ['', RATIO_REQUIRED],
  ])(
    'checks a loaded ratio "%s" itself, before any edit, and sends nothing',
    async (value, message) => {
      renderPanel();
      act(() =>
        useProcessingStore.getState().loadPreset({
          crop_mode: 'aspect_ratio',
          crop_aspect_ratio: value,
        }),
      );
      const ratio = await cropRatio();
      expect(ratio).toHaveAttribute('aria-invalid', 'false');

      fireEvent.click(processAll());
      await waitFor(() => expect(ratio).toHaveFocus());
      expect(ratio).toHaveAccessibleDescription(message);
      expect(api.createJob).not.toHaveBeenCalled();
    },
  );

  it('names in a toast a preset’s option no field can show, and sends nothing', async () => {
    renderPanel();
    act(() => useProcessingStore.getState().loadPreset({ output_format: UNSENDABLE_FORMAT }));
    fireEvent.click(processAll());

    await waitFor(() =>
      expect(toasts()).toEqual([
        'Output Format holds a value that can’t be sent. Pick another preset, or Reset the options.',
      ]),
    );
    expect(onProcessAll).not.toHaveBeenCalled();
    expect(api.createJob).not.toHaveBeenCalled();
  });

  it('sends a valid set: Aspect Ratio 1:1', async () => {
    startWith({ crop_mode: 'aspect_ratio', crop_aspect_ratio: '' });
    renderPanel();
    fireEvent.change(await cropRatio(), { target: { value: '1:1' } });
    fireEvent.click(processAll());

    await waitFor(() => expect(api.createJob).toHaveBeenCalledOnce());
    expect(api.createJob).toHaveBeenCalledWith(
      expect.objectContaining({
        batch_id: 'batch-1',
        crop_mode: 'aspect_ratio',
        crop_aspect_ratio: '1:1',
      }),
    );
  });

  it('neither blocks on nor sends a ratio left behind when Crop Mode went back to None', async () => {
    // What the store holds after 16x9 was typed and Crop Mode set back to None
    startWith({ crop_mode: null, crop_aspect_ratio: '16x9' });
    renderPanel();
    fireEvent.click(processAll());

    await waitFor(() => expect(api.createJob).toHaveBeenCalledOnce());
    expect(api.createJob).toHaveBeenCalledWith(
      expect.objectContaining({ crop_mode: 'none', crop_aspect_ratio: '' }),
    );
  });

  // The system preset seeded from "Responsive 1280w", as GET /presets/{id}/ returns it
  const RESPONSIVE_ID = '0b6f2c4e-8a1d-4f3b-9c5e-7d2a4f6b8c0e';
  const RESPONSIVE_1280: Partial<ProcessingPreset> = {
    id: RESPONSIVE_ID,
    name: 'Responsive 1280w',
    is_system: true,
    target_width: 1280,
    target_height: null,
    resize_mode: 'fit_down',
    output_format: 'webp',
    quality: 85,
    crop_mode: 'none',
    optimize_file_size: false,
    optimize_target_bytes: null,
  };

  it('sends a platform preset by its preset_id while its options are as loaded', async () => {
    renderPanel();
    act(() => useProcessingStore.getState().loadPreset(RESPONSIVE_1280, { sendById: true }));
    await waitFor(() => expect(screen.getByLabelText('Width')).toHaveValue(1280));
    expect(screen.getByLabelText('Height')).toHaveValue(null);
    expect(screen.getByLabelText('Resize Mode')).toHaveTextContent('Fit, never enlarge');
    fireEvent.click(processAll());

    await waitFor(() => expect(api.createJob).toHaveBeenCalledOnce());
    // The API freezes the preset's own values (circle crop and size target included)
    expect(api.createJob).toHaveBeenCalledWith({
      preset_id: RESPONSIVE_ID,
      image_ids: undefined,
      batch_id: 'batch-1',
    });
  });

  it('sends the options inline, fit_down and all, once one is edited after a platform preset', async () => {
    renderPanel();
    act(() => useProcessingStore.getState().loadPreset(RESPONSIVE_1280, { sendById: true }));
    const width = screen.getByLabelText('Width');
    await waitFor(() => expect(width).toHaveValue(1280));
    fireEvent.change(width, { target: { value: '1000' } });
    await waitFor(() =>
      expect(useProcessingStore.getState().currentOptions.target_width).toBe(1000),
    );
    fireEvent.click(processAll());

    await waitFor(() => expect(api.createJob).toHaveBeenCalledOnce());
    const payload = vi.mocked(api.createJob).mock.calls[0][0];
    expect(payload).not.toHaveProperty('preset_id');
    expect(payload).toMatchObject({
      batch_id: 'batch-1',
      resize_mode: 'fit_down',
      target_width: 1000,
      target_height: null,
      output_format: 'webp',
      quality: 85,
    });
  });

  it('keeps a platform preset’s circle crop in the inline options after an edit, and says it is on', async () => {
    renderPanel();
    act(() =>
      useProcessingStore.getState().loadPreset(
        {
          id: '5d3a1c7e-9b2f-4e6a-8c0d-1f3b5d7e9a2c',
          name: 'Instagram Profile',
          is_system: true,
          target_width: 320,
          target_height: 320,
          resize_mode: 'fill',
          output_format: 'png',
          quality: 90,
          crop_mode: 'none',
          circle_crop: true,
          circle_crop_background: '',
        },
        { sendById: true },
      ),
    );
    const width = screen.getByLabelText('Width');
    await waitFor(() => expect(width).toHaveValue(320));
    expect(screen.getByText(/^Circle crop \(from the preset\)/)).toBeInTheDocument();
    fireEvent.change(width, { target: { value: '300' } });
    await waitFor(() =>
      expect(useProcessingStore.getState().currentOptions.target_width).toBe(300),
    );
    fireEvent.click(processAll());

    await waitFor(() => expect(api.createJob).toHaveBeenCalledOnce());
    const payload = vi.mocked(api.createJob).mock.calls[0][0];
    expect(payload).not.toHaveProperty('preset_id');
    expect(payload).toMatchObject({ target_width: 300, resize_mode: 'fill', circle_crop: true });
  });

  it('sends a saved preset, whose crop_mode the API stores as "none"', async () => {
    renderPanel();
    act(() =>
      useProcessingStore.getState().loadPreset({
        crop_mode: 'none',
        target_width: 640,
        output_format: 'webp',
      }),
    );
    await waitFor(() => expect(screen.getByLabelText('Width')).toHaveValue(640));
    fireEvent.click(processAll());

    await waitFor(() => expect(api.createJob).toHaveBeenCalledOnce());
    expect(api.createJob).toHaveBeenCalledWith(
      expect.objectContaining({ crop_mode: 'none', target_width: 640, output_format: 'webp' }),
    );
  });
});
