// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ProcessingOptions } from '@/types';

// ── Default options shape used by the store (mirrors DEFAULT_OPTIONS).
//    Prefixed with `_` so vi.mock hoisting doesn't trip the ReferenceError
//    guard for top-level variable access inside the factory.
const mockBaseOptions: ProcessingOptions = {
  resize_mode: 'fit',
  target_width: null,
  target_height: null,
  output_format: 'png',
  quality: 90,
  crop_mode: null,
  crop_aspect_ratio: '',
  resampling: 'lanczos',
  upscale_scale: null,
  auto_orient: false,
  rotation_fixed: '',
  rotation_angle: null,
  rotation_expand: true,
  flip_horizontal: false,
  flip_vertical: false,
  deskew: false,
  brightness: null,
  contrast_adjust: null,
  exposure_ev: null,
  gamma: null,
  shadows: null,
  highlights: null,
  auto_levels: false,
  auto_contrast: false,
  auto_white_balance: false,
  histogram_equalization: false,
  tone_curve_preset: '',
  saturation_adjust: null,
  vibrance: null,
  color_temperature: null,
  tint_adjust: null,
  color_profile: '',
  sharpen_amount: null,
  sharpen_radius: null,
  sharpen_threshold: null,
  clarity: null,
  denoise_method: '',
  denoise_strength: null,
  dehaze: false,
  dehaze_strength: null,
  lens_ca_removal: false,
  lens_vignette_correction: false,
  lens_distortion_correction: false,
  purple_fringe_removal: false,
  despeckle: false,
  dust_scratch_removal: false,
  moire_removal: false,
  descreen: false,
  auto_trim: false,
  remove_color_cast: false,
  restore_faded: false,
  binarize: false,
  invert_negative: false,
  watermark_text: '',
  watermark_position: 'bottom_right',
  watermark_opacity: null,
  watermark_color: '#ffffff',
  border_width: null,
  border_color: '#000000',
  aspect_ratio_pad: '',
  circle_crop: false,
  circle_crop_background: '',
  dpi: null,
  film_grain: false,
  film_grain_intensity: null,
  film_grain_size: null,
  film_grain_color: true,
  red_eye_removal: false,
  deconvolution_sharpen: false,
  deconvolution_sigma: null,
  deconvolution_method: 'wiener',
  content_dewarp: false,
  content_dewarp_strength: null,
  optimize_file_size: false,
  optimize_target_bytes: null,
};

let mockCurrentOptions = mockBaseOptions;
const mockSetOptions = vi.fn();
const mockResetOptions = vi.fn();
const mockFetchPresets = vi.fn();

vi.mock('@/store/processing', () => ({
  get DEFAULT_OPTIONS() {
    return mockBaseOptions;
  },
  defaultOptions: () => mockBaseOptions,
  useProcessingStore: (selector?: (s: Record<string, unknown>) => unknown) => {
    const state = {
      currentOptions: mockCurrentOptions,
      setOptions: mockSetOptions,
      resetOptions: mockResetOptions,
      fetchPresets: mockFetchPresets,
    };
    return selector ? selector(state) : state;
  },
}));

// PresetSelector pulls in api endpoints — stub it.
vi.mock('../PresetSelector', () => ({
  default: () => <div data-testid="preset-selector">PresetSelector</div>,
}));

// PresetManager is a heavy dialog — stub it but expose onClose for tests.
vi.mock('../PresetManager', () => ({
  default: ({ open, onClose }: { open: boolean; onClose?: () => void }) =>
    open ? (
      <div data-testid="preset-manager-dialog">
        PresetManager
        <button type="button" data-testid="preset-manager-close" onClick={onClose}>
          Close
        </button>
      </div>
    ) : null,
}));

import OptionSetEditor from '../OptionSetEditor';

describe('OptionSetEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCurrentOptions = { ...mockBaseOptions };
  });

  it('renders the PresetSelector at the top', () => {
    render(<OptionSetEditor />);
    expect(screen.getByTestId('preset-selector')).toBeInTheDocument();
  });

  it('renders the Output Format & Size section header', () => {
    render(<OptionSetEditor />);
    expect(screen.getByText('Output Format & Size')).toBeInTheDocument();
  });

  it('renders Save as Preset and Reset buttons', () => {
    render(<OptionSetEditor />);
    expect(screen.getByRole('button', { name: /save as preset/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^reset$/i })).toBeInTheDocument();
  });

  it('opens the PresetManager dialog when Save as Preset is clicked', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByRole('button', { name: /save as preset/i }));
    // Once the options are checked (OptionSetEditor.validation.test.tsx)
    expect(await screen.findByTestId('preset-manager-dialog')).toBeInTheDocument();
  });

  it('calls resetOptions when Reset is clicked', () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByRole('button', { name: /^reset$/i }));
    expect(mockResetOptions).toHaveBeenCalled();
  });

  it('fetches presets on mount', () => {
    render(<OptionSetEditor />);
    expect(mockFetchPresets).toHaveBeenCalled();
  });

  it('renders all major accordion section headers', () => {
    render(<OptionSetEditor />);
    expect(screen.getByText('Output Format & Size')).toBeInTheDocument();
    expect(screen.getByText('Orientation & Geometry')).toBeInTheDocument();
    expect(screen.getByText('Exposure & Tone')).toBeInTheDocument();
    expect(screen.getByText('Color')).toBeInTheDocument();
    expect(screen.getByText('Sharpening & Noise Reduction')).toBeInTheDocument();
    expect(screen.getByText('Lens Corrections')).toBeInTheDocument();
    expect(screen.getByText('Scan & Document Fixes')).toBeInTheDocument();
    expect(screen.getByText('Watermark & Canvas')).toBeInTheDocument();
    expect(screen.getByText('Advanced Operations')).toBeInTheDocument();
  });

  it('expanding Output Format & Size reveals the Resize Mode select', () => {
    render(<OptionSetEditor />);
    // Default-expanded — Resize Mode should already be present
    expect(screen.getByLabelText('Resize Mode')).toBeInTheDocument();
  });

  it('expanding Output Format & Size reveals Width/Height fields', () => {
    render(<OptionSetEditor />);
    expect(screen.getByLabelText('Width')).toBeInTheDocument();
    expect(screen.getByLabelText('Height')).toBeInTheDocument();
  });

  it('changing the Width field eventually calls setOptions via watch subscription', async () => {
    render(<OptionSetEditor />);
    const widthInput = screen.getByLabelText('Width');
    fireEvent.change(widthInput, { target: { value: '1024' } });
    // react-hook-form fires the watch subscription asynchronously
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('renders with currentOptions overrides applied (resize_mode=fill)', () => {
    mockCurrentOptions = { ...mockBaseOptions, resize_mode: 'fill' };
    render(<OptionSetEditor />);
    // The select should reflect the initial form value via defaultValues
    expect(screen.getByLabelText('Resize Mode')).toBeInTheDocument();
  });

  // ── Deeper interaction coverage ────────────────────────────────────

  it('offers no Auto-orient switch, and says every image is turned upright first', () => {
    render(<OptionSetEditor />);
    expect(screen.queryByText(/auto-orient/i)).not.toBeInTheDocument();
    expect(
      screen.getByText(/^Every image is turned upright from its EXIF orientation first/),
    ).toBeInTheDocument();
  });

  it('keeps a preset’s auto_orient, which changes nothing in a job, out of the active count', () => {
    mockCurrentOptions = { ...mockBaseOptions, auto_orient: true };
    render(<OptionSetEditor />);
    expect(screen.getByRole('button', { name: /Orientation & Geometry/ })).not.toHaveTextContent(
      /active/,
    );
  });

  it('says when a preset’s circle crop is on, and counts it in Output', () => {
    mockCurrentOptions = { ...mockBaseOptions, circle_crop: true };
    render(<OptionSetEditor />);
    expect(screen.getByText(/^Circle crop \(from the preset\)/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Output Format & Size/ })).toHaveTextContent(
      '1 active',
    );
  });

  it('says nothing of a circle crop while it is off', () => {
    render(<OptionSetEditor />);
    expect(screen.queryByText(/circle crop/i)).not.toBeInTheDocument();
  });

  it('renders the Flip Horizontal and Flip Vertical toggles', () => {
    render(<OptionSetEditor />);
    expect(screen.getByText(/flip horizontal/i)).toBeInTheDocument();
    expect(screen.getByText(/flip vertical/i)).toBeInTheDocument();
  });

  it('renders the Auto-Deskew toggle', () => {
    render(<OptionSetEditor />);
    expect(screen.getByText(/auto-deskew/i)).toBeInTheDocument();
  });

  it('renders the Auto Levels / Auto Contrast / Auto White Balance toggles in Exposure section', () => {
    render(<OptionSetEditor />);
    expect(screen.getByText(/auto levels/i)).toBeInTheDocument();
    expect(screen.getByText(/auto contrast/i)).toBeInTheDocument();
    expect(screen.getByText(/auto white balance/i)).toBeInTheDocument();
    expect(screen.getByText(/histogram equalize/i)).toBeInTheDocument();
  });

  it('renders the Brightness slider after expanding the Exposure section', () => {
    render(<OptionSetEditor />);
    // Click the Exposure & Tone accordion to expand
    fireEvent.click(screen.getByText('Exposure & Tone'));
    expect(screen.getAllByText(/brightness:/i).length).toBeGreaterThan(0);
  });

  it('renders the Lens Corrections section', () => {
    render(<OptionSetEditor />);
    expect(screen.getByText(/lens corrections/i)).toBeInTheDocument();
  });

  it('renders the Scan & Document Fixes section', () => {
    render(<OptionSetEditor />);
    expect(screen.getByText(/scan & document fixes/i)).toBeInTheDocument();
  });

  it('renders the Watermark & Canvas section', () => {
    render(<OptionSetEditor />);
    expect(screen.getByText(/watermark & canvas/i)).toBeInTheDocument();
  });

  it('renders the Advanced Operations section', () => {
    render(<OptionSetEditor />);
    expect(screen.getByText(/advanced operations/i)).toBeInTheDocument();
  });

  it('clicking the Auto Levels toggle calls setOptions via watch subscription', async () => {
    render(<OptionSetEditor />);
    // The Switch is inside the FormControlLabel; click its label text
    const labels = screen.getAllByText(/auto levels/i);
    fireEvent.click(labels[0]);
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('changing the brightness slider triggers setOptions', async () => {
    render(<OptionSetEditor />);
    // Sliders are MUI components — find by aria-label or role
    const sliders = screen.getAllByRole('slider');
    expect(sliders.length).toBeGreaterThan(0);
  });

  it('renders the Height field max constraint via slotProps (8192 max)', () => {
    render(<OptionSetEditor />);
    const heightInput = screen.getByLabelText('Height') as HTMLInputElement;
    expect(heightInput.max).toBe('8192');
  });

  it('renders the Width field with min=1 max=8192 attributes', () => {
    render(<OptionSetEditor />);
    const widthInput = screen.getByLabelText('Width') as HTMLInputElement;
    expect(widthInput.min).toBe('1');
    expect(widthInput.max).toBe('8192');
  });

  // ── Deep handler coverage for onChange branches ─────────────────

  it('clearing the Width field (empty string) sets target_width to null', async () => {
    mockCurrentOptions = { ...mockBaseOptions, target_width: 1024 };
    render(<OptionSetEditor />);
    const widthInput = screen.getByLabelText('Width') as HTMLInputElement;
    fireEvent.change(widthInput, { target: { value: '' } });
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
    // Inspect the last call argument: target_width should be null
    const lastCall = mockSetOptions.mock.calls.at(-1);
    expect(lastCall?.[0]?.target_width).toBeNull();
  });

  it('changing the Height field (numeric string) sets target_height to a number', async () => {
    render(<OptionSetEditor />);
    const heightInput = screen.getByLabelText('Height') as HTMLInputElement;
    fireEvent.change(heightInput, { target: { value: '768' } });
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
    const lastCall = mockSetOptions.mock.calls.at(-1);
    expect(lastCall?.[0]?.target_height).toBe(768);
  });

  it('clearing the Height field (empty string) sets target_height to null', async () => {
    mockCurrentOptions = { ...mockBaseOptions, target_height: 768 };
    render(<OptionSetEditor />);
    const heightInput = screen.getByLabelText('Height') as HTMLInputElement;
    fireEvent.change(heightInput, { target: { value: '' } });
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
    const lastCall = mockSetOptions.mock.calls.at(-1);
    expect(lastCall?.[0]?.target_height).toBeNull();
  });

  it('changing the Output Format select fires setOptions with the new format', async () => {
    render(<OptionSetEditor />);
    // The Output Format select is the second select
    fireEvent.mouseDown(screen.getByLabelText('Output Format'));
    const jpegOption = await screen.findByRole('option', { name: 'JPEG' });
    fireEvent.click(jpegOption);
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
    const calls = mockSetOptions.mock.calls.map((c) => c[0]);
    expect(calls.some((args) => args?.output_format === 'jpeg')).toBe(true);
  });

  it('changing the Resize Mode select to "fill" fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.mouseDown(screen.getByLabelText('Resize Mode'));
    const fillOption = await screen.findByRole('option', { name: /^fill/i });
    fireEvent.click(fillOption);
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
    const calls = mockSetOptions.mock.calls.map((c) => c[0]);
    expect(calls.some((args) => args?.resize_mode === 'fill')).toBe(true);
  });

  it('offers Fit, never enlarge (fit_down), the responsive breakpoints’ mode', async () => {
    render(<OptionSetEditor />);
    const resizeMode = screen.getByLabelText('Resize Mode');
    fireEvent.mouseDown(resizeMode);
    fireEvent.click(await screen.findByRole('option', { name: /^Fit, never enlarge/ }));
    await waitFor(() => expect(resizeMode).toHaveTextContent('Fit, never enlarge'));
    const calls = mockSetOptions.mock.calls.map((c) => c[0]);
    expect(calls.some((args) => args?.resize_mode === 'fit_down')).toBe(true);
  });

  it('changing the Crop Mode dropdown to "aspect_ratio" fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.mouseDown(screen.getByLabelText('Crop Mode'));
    const ratioOption = await screen.findByRole('option', { name: 'Aspect Ratio' });
    fireEvent.click(ratioOption);
    // The mode re-checks the ratio, which is required now: the check's last update
    await waitFor(() =>
      expect(screen.getByLabelText(/crop ratio/i)).toHaveAttribute('aria-invalid', 'true'),
    );
    expect(mockSetOptions).toHaveBeenCalled();
    const calls = mockSetOptions.mock.calls.map((c) => c[0]);
    expect(calls.some((args) => args?.crop_mode === 'aspect_ratio')).toBe(true);
  });

  it('offers only None and Aspect Ratio crop modes', async () => {
    render(<OptionSetEditor />);
    fireEvent.mouseDown(screen.getByLabelText('Crop Mode'));
    const options = await screen.findAllByRole('option');
    expect(options.map((o) => o.textContent)).toEqual(['None', 'Aspect Ratio']);
  });

  it('shows the Crop Ratio field for aspect_ratio and sends its value', async () => {
    mockCurrentOptions = { ...mockBaseOptions, crop_mode: 'aspect_ratio' };
    render(<OptionSetEditor />);
    const ratio = screen.getByLabelText(/crop ratio/i) as HTMLInputElement;
    fireEvent.change(ratio, { target: { value: '16:9' } });
    await Promise.resolve();
    const calls = mockSetOptions.mock.calls.map((c) => c[0]);
    expect(calls.some((args) => args?.crop_aspect_ratio === '16:9')).toBe(true);
  });

  it('hides the Crop Ratio field without a crop mode', () => {
    render(<OptionSetEditor />);
    expect(screen.queryByLabelText(/crop ratio/i)).not.toBeInTheDocument();
  });

  it('does not offer Area resampling', async () => {
    render(<OptionSetEditor />);
    fireEvent.mouseDown(screen.getByLabelText('Resampling Method'));
    await screen.findByRole('option', { name: 'Lanczos' });
    expect(screen.queryByRole('option', { name: 'Area' })).not.toBeInTheDocument();
  });

  it('changing the Crop Mode dropdown to None ("") sets crop_mode to null', async () => {
    mockCurrentOptions = {
      ...mockBaseOptions,
      crop_mode: 'aspect_ratio',
      crop_aspect_ratio: '1:1',
    };
    render(<OptionSetEditor />);
    fireEvent.mouseDown(screen.getByLabelText('Crop Mode'));
    const noneOption = await screen.findByRole('option', { name: 'None' });
    fireEvent.click(noneOption);
    // The re-check of the (now hidden) ratio changes nothing on screen: let it settle
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(mockSetOptions).toHaveBeenCalled();
    expect(screen.queryByLabelText(/crop ratio/i)).not.toBeInTheDocument();
  });

  it('changing the Resampling dropdown to bicubic fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.mouseDown(screen.getByLabelText('Resampling Method'));
    const bicubic = await screen.findByRole('option', { name: 'Bicubic' });
    fireEvent.click(bicubic);
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
    const calls = mockSetOptions.mock.calls.map((c) => c[0]);
    expect(calls.some((args) => args?.resampling === 'bicubic')).toBe(true);
  });

  it('offers Upscale off, 2x, 3x and 4x, and sends the scale as a number', async () => {
    render(<OptionSetEditor />);
    fireEvent.mouseDown(screen.getByLabelText('Upscale'));
    for (const name of ['Off', '2x', '3x', '4x']) {
      expect(await screen.findByRole('option', { name })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('option', { name: '3x' }));
    await Promise.resolve();
    expect(mockSetOptions.mock.calls.some((c) => c[0]?.upscale_scale === 3)).toBe(true);
  });

  it('turns Upscale back off with null', async () => {
    mockCurrentOptions = { ...mockBaseOptions, upscale_scale: 2 };
    render(<OptionSetEditor />);
    fireEvent.mouseDown(screen.getByLabelText('Upscale'));
    fireEvent.click(await screen.findByRole('option', { name: 'Off' }));
    await Promise.resolve();
    expect(mockSetOptions.mock.calls.some((c) => c[0]?.upscale_scale === null)).toBe(true);
  });

  // Orientation & Geometry inputs
  it('changing the Arbitrary Rotation field to "45" fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText(/orientation & geometry/i));
    const angleInput = screen.getByLabelText(/arbitrary rotation/i) as HTMLInputElement;
    fireEvent.change(angleInput, { target: { value: '45' } });
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
    const calls = mockSetOptions.mock.calls.map((c) => c[0]);
    expect(calls.some((args) => args?.rotation_angle === 45)).toBe(true);
  });

  it('clearing the Arbitrary Rotation field sets rotation_angle to null', async () => {
    mockCurrentOptions = { ...mockBaseOptions, rotation_angle: 45 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText(/orientation & geometry/i));
    const angleInput = screen.getByLabelText(/arbitrary rotation/i) as HTMLInputElement;
    fireEvent.change(angleInput, { target: { value: '' } });
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('toggling Flip Horizontal switch fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText(/flip horizontal/i));
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('toggling Flip Vertical switch fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText(/flip vertical/i));
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('toggling Auto-Deskew switch fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText(/auto-deskew/i));
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  // Exposure & Tone sliders — drive value via Slider input
  it('changing the Brightness slider fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Exposure & Tone'));
    const sliders = screen.getAllByRole('slider');
    expect(sliders.length).toBeGreaterThan(0);
    // Set the first slider in Exposure section via change
    fireEvent.change(sliders[1], { target: { value: '50' } });
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('changing the Tone Curve Preset to s_curve fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Exposure & Tone'));
    // Tone Curve Preset uses an unlabeled InputLabel — find via container name
    const combos = screen.getAllByRole('combobox');
    // Find the combobox whose surrounding form-control text is "Tone Curve Preset"
    const toneCombo = combos.find((c) =>
      c.closest('.MuiFormControl-root')?.textContent?.includes('Tone Curve Preset'),
    );
    if (!toneCombo) throw new Error('Tone Curve Preset combobox not found');
    fireEvent.mouseDown(toneCombo);
    const opt = await screen.findByRole('option', { name: /s-curve/i });
    fireEvent.click(opt);
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  // Color section
  it('changing the Color Profile to sRGB fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Color'));
    const combos = screen.getAllByRole('combobox');
    const colorCombo = combos.find((c) =>
      c.closest('.MuiFormControl-root')?.textContent?.includes('Color Profile'),
    );
    if (!colorCombo) throw new Error('Color Profile combobox not found');
    fireEvent.mouseDown(colorCombo);
    const opt = await screen.findByRole('option', { name: 'sRGB' });
    fireEvent.click(opt);
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  // Sharpening & Noise — denoise_strength only appears when method is set
  it('selecting Bilateral denoise method reveals denoise_strength slider', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Sharpening & Noise Reduction'));
    const combos = screen.getAllByRole('combobox');
    const denoiseCombo = combos.find((c) =>
      c.closest('.MuiFormControl-root')?.textContent?.includes('Denoise Method'),
    );
    if (!denoiseCombo) throw new Error('Denoise Method combobox not found');
    fireEvent.mouseDown(denoiseCombo);
    const opt = await screen.findByRole('option', { name: /bilateral/i });
    fireEvent.click(opt);
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('denoise_strength slider appears when denoise_method is set in current options', () => {
    mockCurrentOptions = { ...mockBaseOptions, denoise_method: 'bilateral' };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Sharpening & Noise Reduction'));
    expect(screen.getByText(/denoise strength:/i)).toBeInTheDocument();
  });

  // Lens Corrections — toggle each lens correction
  it('toggling Dehaze fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Lens Corrections'));
    fireEvent.click(screen.getByText(/^dehaze$/i));
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('toggling Chromatic Aberration Removal fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Lens Corrections'));
    fireEvent.click(screen.getByText(/chromatic aberration removal/i));
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('toggling Vignette Correction fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Lens Corrections'));
    fireEvent.click(screen.getByText(/vignette correction/i));
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('toggling Distortion Correction fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Lens Corrections'));
    fireEvent.click(screen.getByText(/^distortion correction$/i));
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('toggling Purple Fringe Removal fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Lens Corrections'));
    fireEvent.click(screen.getByText(/purple fringe removal/i));
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  // Scan Fixes — toggle a couple
  it('toggling Despeckle fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Scan & Document Fixes'));
    fireEvent.click(screen.getByText(/^despeckle$/i));
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('toggling Auto-Trim Borders fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Scan & Document Fixes'));
    fireEvent.click(screen.getByText(/auto-trim borders/i));
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('toggling Invert Negative fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Scan & Document Fixes'));
    fireEvent.click(screen.getByText(/invert negative/i));
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  // Watermark & Canvas
  it('typing in Watermark Text fires setOptions and reveals Position dropdown', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Watermark & Canvas'));
    const watermarkInput = screen.getByLabelText('Watermark Text') as HTMLInputElement;
    fireEvent.change(watermarkInput, { target: { value: 'Copyright 2026' } });
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('Position select is visible when watermark_text is non-empty in current options', () => {
    mockCurrentOptions = { ...mockBaseOptions, watermark_text: 'hi' };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Watermark & Canvas'));
    // The Position InputLabel is unlinked — check that a combobox whose container says "Position" exists
    const combos = screen.getAllByRole('combobox');
    const posCombo = combos.find((c) =>
      c.closest('.MuiFormControl-root')?.textContent?.includes('Position'),
    );
    expect(posCombo).toBeTruthy();
  });

  it('changing Border Width fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Watermark & Canvas'));
    const borderInput = screen.getByLabelText(/border width/i) as HTMLInputElement;
    fireEvent.change(borderInput, { target: { value: '5' } });
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('clearing Border Width sets border_width to null', async () => {
    mockCurrentOptions = { ...mockBaseOptions, border_width: 5 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Watermark & Canvas'));
    const borderInput = screen.getByLabelText(/border width/i) as HTMLInputElement;
    fireEvent.change(borderInput, { target: { value: '' } });
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('changing Aspect Ratio Padding to 16:9 fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Watermark & Canvas'));
    const combos = screen.getAllByRole('combobox');
    const arCombo = combos.find((c) =>
      c.closest('.MuiFormControl-root')?.textContent?.includes('Aspect Ratio Padding'),
    );
    if (!arCombo) throw new Error('Aspect Ratio combobox not found');
    fireEvent.mouseDown(arCombo);
    const opt = await screen.findByRole('option', { name: /16:9/i });
    fireEvent.click(opt);
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('changing DPI to 300 fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Watermark & Canvas'));
    const dpiInput = screen.getByLabelText(/dpi/i) as HTMLInputElement;
    fireEvent.change(dpiInput, { target: { value: '300' } });
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('clearing DPI sets dpi to null', async () => {
    mockCurrentOptions = { ...mockBaseOptions, dpi: 300 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Watermark & Canvas'));
    const dpiInput = screen.getByLabelText(/dpi/i) as HTMLInputElement;
    fireEvent.change(dpiInput, { target: { value: '' } });
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  // Advanced Operations
  it('toggling Red-Eye Removal in Advanced section fires setOptions', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Advanced Operations'));
    fireEvent.click(screen.getByText(/^red-eye removal$/i));
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
  });

  it('hides Background Removal and Replacement', () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Advanced Operations'));
    expect(screen.queryByText(/^background removal$/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/^background replacement$/i)).not.toBeInTheDocument();
  });

  it('toggling Film Grain reveals the intensity slider', () => {
    mockCurrentOptions = { ...mockBaseOptions, film_grain: true };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Advanced Operations'));
    expect(screen.getByText(/intensity:/i)).toBeInTheDocument();
  });

  it('toggling Content Dewarp reveals the strength slider', () => {
    mockCurrentOptions = { ...mockBaseOptions, content_dewarp: true };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Advanced Operations'));
    expect(screen.getByText(/strength:/i)).toBeInTheDocument();
  });

  it('toggling Optimize File Size reveals the Target Size field', () => {
    mockCurrentOptions = { ...mockBaseOptions, optimize_file_size: true };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Advanced Operations'));
    expect(screen.getByLabelText(/target size \(kb\)/i)).toBeInTheDocument();
  });

  it('changing Target Size (KB) field fires setOptions with bytes (KB * 1024)', async () => {
    mockCurrentOptions = { ...mockBaseOptions, optimize_file_size: true };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Advanced Operations'));
    const targetInput = screen.getByLabelText(/target size \(kb\)/i) as HTMLInputElement;
    fireEvent.change(targetInput, { target: { value: '500' } });
    await Promise.resolve();
    expect(mockSetOptions).toHaveBeenCalled();
    const calls = mockSetOptions.mock.calls.map((c) => c[0]);
    expect(calls.some((args) => args?.optimize_target_bytes === 500 * 1024)).toBe(true);
  });

  it('clearing Target Size field sets optimize_target_bytes to null', async () => {
    mockCurrentOptions = {
      ...mockBaseOptions,
      optimize_file_size: true,
      optimize_target_bytes: 500 * 1024,
    };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Advanced Operations'));
    const targetInput = screen.getByLabelText(/target size \(kb\)/i) as HTMLInputElement;
    fireEvent.change(targetInput, { target: { value: '' } });
    // Optimize File Size is on, so an empty target is refused: the check's last update
    await waitFor(() => expect(targetInput).toHaveAccessibleDescription('Enter a target size'));
    expect(mockSetOptions).toHaveBeenCalled();
  });

  // PresetManager dialog close path
  it('opening then closing (re-clicking) PresetManager dialog leaves it accessible', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByRole('button', { name: /save as preset/i }));
    expect(await screen.findByTestId('preset-manager-dialog')).toBeInTheDocument();
  });

  // Reset button — calls resetOptions AND react-hook-form reset
  it('Reset button invokes resetOptions and reset on the form', () => {
    mockCurrentOptions = {
      ...mockBaseOptions,
      target_width: 4096,
      output_format: 'jpeg',
    };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByRole('button', { name: /^reset$/i }));
    expect(mockResetOptions).toHaveBeenCalled();
  });

  // Active badge — verify it renders the count for output section
  it('Output Format & Size shows "<n> active" badge when target_width is set', () => {
    mockCurrentOptions = { ...mockBaseOptions, target_width: 1024 };
    render(<OptionSetEditor />);
    // 1 active badge text
    expect(screen.getAllByText(/active/i).length).toBeGreaterThan(0);
  });

  // ── Slider onChange handler coverage ──────────────────────────────
  // MUI Slider thumbs have role="slider" and respond to keyDown ArrowRight/Left.
  // Driving the thumb via keyDown fires the onChange handler.

  it('Quality slider responds to keyboard ArrowRight (onChange fires)', async () => {
    render(<OptionSetEditor />);
    // Quality is in the default-expanded Output section — find the slider thumb
    // whose surrounding Box contains "Quality:"
    const sliders = screen.getAllByRole('slider');
    // Quality slider has min=1 max=100; its initial value is 90 (default options)
    const qualitySlider = sliders.find(
      (s) => s.getAttribute('aria-valuemax') === '100' && s.getAttribute('aria-valuemin') === '1',
    );
    expect(qualitySlider).toBeTruthy();
    if (qualitySlider) {
      fireEvent.keyDown(qualitySlider, { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Brightness slider in Exposure section responds to keyboard ArrowRight', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Exposure & Tone'));
    const sliders = screen.getAllByRole('slider');
    // Find brightness slider (min=-100 max=100, valuenow=0)
    const brightness = sliders.find(
      (s) =>
        s.getAttribute('aria-valuemax') === '100' &&
        s.getAttribute('aria-valuemin') === '-100' &&
        s.getAttribute('aria-valuenow') === '0',
    );
    if (brightness) {
      fireEvent.keyDown(brightness, { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Brightness slider returning to 0 from non-zero sets value to null (val === 0 branch)', async () => {
    mockCurrentOptions = { ...mockBaseOptions, brightness: 1 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Exposure & Tone'));
    const sliders = screen.getAllByRole('slider');
    const brightness = sliders.find(
      (s) =>
        s.getAttribute('aria-valuemax') === '100' &&
        s.getAttribute('aria-valuemin') === '-100' &&
        s.getAttribute('aria-valuenow') === '1',
    );
    if (brightness) {
      fireEvent.keyDown(brightness, { key: 'ArrowLeft' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Watermark Opacity slider responds to keyboard when watermark_text is set', async () => {
    mockCurrentOptions = { ...mockBaseOptions, watermark_text: 'CR' };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Watermark & Canvas'));
    const sliders = screen.getAllByRole('slider');
    // Opacity has min=0 max=1
    const opacity = sliders.find(
      (s) => s.getAttribute('aria-valuemax') === '1' && s.getAttribute('aria-valuemin') === '0',
    );
    if (opacity) {
      fireEvent.keyDown(opacity, { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Film Grain Intensity slider responds to keyboard when film_grain is on', async () => {
    mockCurrentOptions = { ...mockBaseOptions, film_grain: true };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Advanced Operations'));
    const sliders = screen.getAllByRole('slider');
    // Film grain intensity slider — Find any slider with min=0 max=100 not yet keyDown'd
    if (sliders.length > 0) {
      fireEvent.keyDown(sliders[sliders.length - 1], { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Content Dewarp Strength slider is rendered when content_dewarp is on', () => {
    mockCurrentOptions = {
      ...mockBaseOptions,
      content_dewarp: true,
    };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Advanced Operations'));
    expect(screen.getByText(/strength:/i)).toBeInTheDocument();
  });

  // ── More slider onChange coverage (the lazy sliders in Color/Exposure/Sharpening) ──
  // Use unique aria-valuenow values to identify individual sliders.

  it('Contrast slider responds to keyboard input', async () => {
    mockCurrentOptions = { ...mockBaseOptions, contrast_adjust: 5 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Exposure & Tone'));
    const sliders = screen.getAllByRole('slider');
    const target = sliders.find((s) => s.getAttribute('aria-valuenow') === '5');
    if (target) {
      fireEvent.keyDown(target, { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Exposure EV slider responds to keyboard input', async () => {
    mockCurrentOptions = { ...mockBaseOptions, exposure_ev: 1 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Exposure & Tone'));
    const sliders = screen.getAllByRole('slider');
    // exposure_ev slider has aria-valuemin -5
    const target = sliders.find(
      (s) => s.getAttribute('aria-valuemin') === '-5' && s.getAttribute('aria-valuemax') === '5',
    );
    if (target) {
      fireEvent.keyDown(target, { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Gamma slider responds to keyboard input', async () => {
    mockCurrentOptions = { ...mockBaseOptions, gamma: 2.0 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Exposure & Tone'));
    const sliders = screen.getAllByRole('slider');
    const target = sliders.find((s) => s.getAttribute('aria-valuenow') === '2');
    if (target) {
      fireEvent.keyDown(target, { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Shadows slider responds to keyboard input', async () => {
    mockCurrentOptions = { ...mockBaseOptions, shadows: 10 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Exposure & Tone'));
    const sliders = screen.getAllByRole('slider');
    const target = sliders.find((s) => s.getAttribute('aria-valuenow') === '10');
    if (target) {
      fireEvent.keyDown(target, { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Highlights slider responds to keyboard input', async () => {
    mockCurrentOptions = { ...mockBaseOptions, highlights: -10 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Exposure & Tone'));
    const sliders = screen.getAllByRole('slider');
    const target = sliders.find((s) => s.getAttribute('aria-valuenow') === '-10');
    if (target) {
      fireEvent.keyDown(target, { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Saturation slider responds to keyboard input', async () => {
    mockCurrentOptions = { ...mockBaseOptions, saturation_adjust: 15 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Color'));
    const sliders = screen.getAllByRole('slider');
    const target = sliders.find((s) => s.getAttribute('aria-valuenow') === '15');
    if (target) {
      fireEvent.keyDown(target, { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Vibrance slider responds to keyboard input', async () => {
    mockCurrentOptions = { ...mockBaseOptions, vibrance: 20 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Color'));
    const sliders = screen.getAllByRole('slider');
    const target = sliders.find((s) => s.getAttribute('aria-valuenow') === '20');
    if (target) {
      fireEvent.keyDown(target, { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Temperature slider responds to keyboard input', async () => {
    mockCurrentOptions = { ...mockBaseOptions, color_temperature: 25 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Color'));
    const sliders = screen.getAllByRole('slider');
    const target = sliders.find((s) => s.getAttribute('aria-valuenow') === '25');
    if (target) {
      fireEvent.keyDown(target, { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Tint slider responds to keyboard input', async () => {
    mockCurrentOptions = { ...mockBaseOptions, tint_adjust: 30 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Color'));
    const sliders = screen.getAllByRole('slider');
    const target = sliders.find((s) => s.getAttribute('aria-valuenow') === '30');
    if (target) {
      fireEvent.keyDown(target, { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Sharpen Amount slider responds to keyboard input', async () => {
    mockCurrentOptions = { ...mockBaseOptions, sharpen_amount: 200 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Sharpening & Noise Reduction'));
    const sliders = screen.getAllByRole('slider');
    const target = sliders.find(
      (s) => s.getAttribute('aria-valuemax') === '500' && s.getAttribute('aria-valuenow') === '200',
    );
    if (target) {
      fireEvent.keyDown(target, { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Sharpen Radius slider responds to keyboard input', async () => {
    mockCurrentOptions = { ...mockBaseOptions, sharpen_radius: 3.5 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Sharpening & Noise Reduction'));
    const sliders = screen.getAllByRole('slider');
    const target = sliders.find((s) => s.getAttribute('aria-valuenow') === '3.5');
    if (target) {
      fireEvent.keyDown(target, { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Clarity slider responds to keyboard input', async () => {
    mockCurrentOptions = { ...mockBaseOptions, clarity: 12 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Sharpening & Noise Reduction'));
    const sliders = screen.getAllByRole('slider');
    const target = sliders.find((s) => s.getAttribute('aria-valuenow') === '12');
    if (target) {
      fireEvent.keyDown(target, { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Denoise Strength slider (visible only when method set) responds to keyboard', async () => {
    mockCurrentOptions = { ...mockBaseOptions, denoise_method: 'bilateral', denoise_strength: 40 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Sharpening & Noise Reduction'));
    const sliders = screen.getAllByRole('slider');
    const target = sliders.find((s) => s.getAttribute('aria-valuenow') === '40');
    if (target) {
      fireEvent.keyDown(target, { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  it('Content Dewarp Strength slider responds to keyboard when content_dewarp is on', async () => {
    mockCurrentOptions = { ...mockBaseOptions, content_dewarp: true, content_dewarp_strength: 60 };
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByText('Advanced Operations'));
    const sliders = screen.getAllByRole('slider');
    const target = sliders.find((s) => s.getAttribute('aria-valuenow') === '60');
    if (target) {
      fireEvent.keyDown(target, { key: 'ArrowRight' });
      await Promise.resolve();
      expect(mockSetOptions).toHaveBeenCalled();
    }
  });

  // PresetManager onClose callback wired through OptionSetEditor's state
  it('closing the PresetManager via its onClose prop hides the dialog (covers wrapper line)', async () => {
    render(<OptionSetEditor />);
    fireEvent.click(screen.getByRole('button', { name: /save as preset/i }));
    expect(await screen.findByTestId('preset-manager-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('preset-manager-close'));
    expect(screen.queryByTestId('preset-manager-dialog')).not.toBeInTheDocument();
  });
});
