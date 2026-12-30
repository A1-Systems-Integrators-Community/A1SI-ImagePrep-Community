// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
  type SyntheticEvent,
} from 'react';
import { flushSync } from 'react-dom';
import { useForm, Controller } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Box,
  Button,
  FormControl,
  FormControlLabel,
  FormHelperText,
  InputLabel,
  MenuItem,
  Select,
  Slider,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import SaveIcon from '@mui/icons-material/Save';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import RotateRightIcon from '@mui/icons-material/RotateRight';
import TuneIcon from '@mui/icons-material/Tune';
import PaletteIcon from '@mui/icons-material/Palette';
import DeblurIcon from '@mui/icons-material/Deblur';
import AutoFixHighIcon from '@mui/icons-material/AutoFixHigh';
import ScannerIcon from '@mui/icons-material/Scanner';
import BrandingWatermarkIcon from '@mui/icons-material/BrandingWatermark';
import { useProcessingStore, DEFAULT_OPTIONS, defaultOptions } from '@/store/processing';
import { useNotificationsStore } from '@/store/notifications';
import PresetSelector from './PresetSelector';
import PresetManager from './PresetManager';
import { pageModule } from '@/modules';
import type { ProcessingOptions } from '@/types';

// ── Zod schema ───────────────────────────────────────────────────────
//
// It refuses what the API refuses (engine/packages/jobs-api/src/options.ts), so Process All never sends
// a job the API answers 400. A field typed into shows its message under itself; a field set only by
// a slider, a select or a switch, or not shown at all, gets only the API's own rule, since a rule
// the user can neither see nor fix would stop Process All without a word (a preset made through
// the API can hold any value the API accepts).

const WIDTH_MESSAGE = 'Use a whole number from 1 to 8192';
const ROTATION_MESSAGE = 'Use -360 to 360 degrees';
const BORDER_MESSAGE = 'Use a whole number from 0 to 500';
const DPI_MESSAGE = 'Use a whole number from 1 to 4800';
const CROP_RATIO_REQUIRED = 'Enter a ratio, e.g. 16:9';
const CROP_RATIO_FORMAT = 'Use W:H, e.g. 16:9';
const CROP_RATIO_POSITIVE = 'Both numbers must be at least 1';
const TARGET_SIZE_REQUIRED = 'Enter a target size';
const TARGET_SIZE_RANGE = 'Use 1 to 48,828 KB';
const CROP_RATIO_HINT = 'Largest centered crop with this ratio';

/** A whole number from min to max, or empty. `multipleOf`, not `int`: Zod stops at a failed `int`. */
const wholeNumber = (min: number, max: number, message: string) =>
  z.number(message).multipleOf(1, message).min(min, message).max(max, message).nullable();

/** Why `parseAspectRatio` (engine pixels) would refuse the ratio, or null. */
function cropRatioProblem(ratio: string): string | null {
  const value = ratio.trim();
  if (!value) return CROP_RATIO_REQUIRED;
  const parts = /^(\d{1,4}):(\d{1,4})$/.exec(value);
  if (!parts) return CROP_RATIO_FORMAT;
  if (Number(parts[1]) === 0 || Number(parts[2]) === 0) return CROP_RATIO_POSITIVE;
  return null;
}

const processingOptionsSchema = z
  .object({
    // ProcessingPreset.ResizeMode, which both request schemas take; fit_down is the breakpoints' mode
    resize_mode: z.enum(['fit', 'fit_down', 'fill', 'exact', 'percent']),
    target_width: wholeNumber(1, 8192, WIDTH_MESSAGE),
    target_height: wholeNumber(1, 8192, WIDTH_MESSAGE),
    output_format: z.enum(['jpeg', 'png', 'webp', 'avif']),
    quality: z.number().int().min(1).max(100),
    crop_mode: z.enum(['aspect_ratio']).nullable(),
    // Checked below, and only for crop_mode "aspect_ratio": without it the ratio isn't sent
    crop_aspect_ratio: z.string(),
    resampling: z.enum(['lanczos', 'bicubic', 'bilinear', 'nearest']),
    upscale_scale: z.union([z.literal(2), z.literal(3), z.literal(4)]).nullable(),
    // Orientation & geometry
    auto_orient: z.boolean(),
    rotation_fixed: z.string(),
    rotation_angle: z
      .number(ROTATION_MESSAGE)
      .min(-360, ROTATION_MESSAGE)
      .max(360, ROTATION_MESSAGE)
      .nullable(),
    rotation_expand: z.boolean(),
    flip_horizontal: z.boolean(),
    flip_vertical: z.boolean(),
    deskew: z.boolean(),
    // Exposure & tone
    brightness: z.number().nullable(),
    contrast_adjust: z.number().nullable(),
    exposure_ev: z.number().nullable(),
    gamma: z.number().nullable(),
    shadows: z.number().nullable(),
    highlights: z.number().nullable(),
    auto_levels: z.boolean(),
    auto_contrast: z.boolean(),
    auto_white_balance: z.boolean(),
    histogram_equalization: z.boolean(),
    tone_curve_preset: z.string(),
    // Color
    saturation_adjust: z.number().nullable(),
    vibrance: z.number().nullable(),
    color_temperature: z.number().nullable(),
    tint_adjust: z.number().nullable(),
    color_profile: z.string(),
    // Sharpening
    sharpen_amount: z.number().nullable(),
    sharpen_radius: z.number().nullable(),
    sharpen_threshold: z.number().int().nullable(),
    clarity: z.number().nullable(),
    // Noise reduction
    denoise_method: z.string(),
    denoise_strength: z.number().nullable(),
    // Lens corrections
    dehaze: z.boolean(),
    dehaze_strength: z.number().nullable(),
    lens_ca_removal: z.boolean(),
    lens_vignette_correction: z.boolean(),
    lens_distortion_correction: z.boolean(),
    purple_fringe_removal: z.boolean(),
    // Scan fixes
    despeckle: z.boolean(),
    dust_scratch_removal: z.boolean(),
    moire_removal: z.boolean(),
    descreen: z.boolean(),
    auto_trim: z.boolean(),
    remove_color_cast: z.boolean(),
    restore_faded: z.boolean(),
    binarize: z.boolean(),
    invert_negative: z.boolean(),
    // Watermark
    watermark_text: z.string(),
    watermark_position: z.string(),
    watermark_opacity: z.number().nullable(),
    watermark_color: z.string(),
    // Canvas / border
    border_width: wholeNumber(0, 500, BORDER_MESSAGE),
    border_color: z.string(),
    aspect_ratio_pad: z.string(),
    // No control: a preset's circle crop (a platform profile photo), sent as it came
    circle_crop: z.boolean(),
    circle_crop_background: z.string(),
    dpi: wholeNumber(1, 4800, DPI_MESSAGE),
    // Advanced operations
    film_grain: z.boolean(),
    film_grain_intensity: z.number().min(0).max(100).nullable(),
    film_grain_size: z.number().min(0.5).max(5).nullable(),
    film_grain_color: z.boolean(),
    red_eye_removal: z.boolean(),
    deconvolution_sharpen: z.boolean(),
    deconvolution_sigma: z.number().min(0.5).max(10).nullable(),
    deconvolution_method: z.string(),
    content_dewarp: z.boolean(),
    content_dewarp_strength: z.number().min(0).max(100).nullable(),
    optimize_file_size: z.boolean(),
    // Checked below, and only while Optimize File Size is on: off, the size isn't sent
    optimize_target_bytes: z.custom<number | null>(
      (value) => value === null || typeof value === 'number',
    ),
  })
  // validate_option_combinations: a crop needs its ratio, a size target its size
  .superRefine(
    (options, ctx) => {
      // `when` runs this over values that failed their own type check too
      if (options.crop_mode === 'aspect_ratio' && typeof options.crop_aspect_ratio === 'string') {
        const message = cropRatioProblem(options.crop_aspect_ratio);
        if (message) ctx.addIssue({ code: 'custom', path: ['crop_aspect_ratio'], message });
      }
      if (options.optimize_file_size) {
        const bytes = options.optimize_target_bytes;
        const message =
          bytes === null
            ? TARGET_SIZE_REQUIRED
            : Number.isInteger(bytes) && bytes >= 1024 && bytes <= 50_000_000
              ? null
              : TARGET_SIZE_RANGE;
        if (message) ctx.addIssue({ code: 'custom', path: ['optimize_target_bytes'], message });
      }
    },
    // Also after a field failed, so each message shows in the same pass
    { when: () => true },
  );

/** The schema, with a module's rules for its own options. */
function optionsSchema() {
  const own = Object.entries(pageModule.options?.fields ?? {}).map(([name, { rule }]) => [
    name,
    rule,
  ]);
  return processingOptionsSchema.safeExtend(
    Object.fromEntries(own) as object,
  ) as typeof processingOptionsSchema;
}

type FormValues = ProcessingOptions;

// ── Component ────────────────────────────────────────────────────────

/** The sections that hold a field with a message; they open when a check finds an error in them. */
type MessageSection = 'output' | 'orientation' | 'canvas' | 'advanced';

const SECTION_OF: Partial<Record<keyof FormValues, MessageSection>> = {
  target_width: 'output',
  target_height: 'output',
  crop_aspect_ratio: 'output',
  rotation_angle: 'orientation',
  border_width: 'canvas',
  dpi: 'canvas',
  optimize_target_bytes: 'advanced',
};

/**
 * Fields of SECTION_OF that render only while their switch is on (Crop Mode's Aspect Ratio,
 * Optimize File Size). Off, a failure there has no field to show it, so the toast names it.
 */
const SHOWN_WHILE: Partial<Record<keyof FormValues, (values: FormValues) => boolean>> = {
  crop_aspect_ratio: (values) => values.crop_mode === 'aspect_ratio',
  optimize_target_bytes: (values) => values.optimize_file_size,
};

/** Whether a field with a message is on screen for these values (in its section, open or not). */
const isShown = (name: keyof FormValues, values: FormValues) =>
  SECTION_OF[name] !== undefined && (SHOWN_WHILE[name]?.(values) ?? true);

/** The fields in the order the form shows them, so the first one with an error gets the focus; a module's come last. */
const fieldOrder = () =>
  [
    ...Object.keys(processingOptionsSchema.shape),
    ...Object.keys(pageModule.options?.fields ?? {}),
  ] as (keyof FormValues)[];

/**
 * Names for the options the schema can refuse with no message under a field: values a preset
 * brought in that its controls can't show. A toast names them instead.
 */
const FIELD_LABELS: Partial<Record<keyof FormValues, string>> = {
  resize_mode: 'Resize Mode',
  output_format: 'Output Format',
  quality: 'Quality',
  crop_mode: 'Crop Mode',
  crop_aspect_ratio: 'Crop Ratio',
  resampling: 'Resampling Method',
  upscale_scale: 'Upscale',
  sharpen_threshold: 'Sharpen Threshold',
  film_grain_intensity: 'Film Grain Intensity',
  film_grain_size: 'Film Grain Size',
  deconvolution_sigma: 'Deconvolution Sigma',
  content_dewarp_strength: 'Content Dewarp Strength',
  optimize_target_bytes: 'Target Size',
  circle_crop: 'Circle Crop',
  circle_crop_background: 'Circle Crop Background',
};

const labelOf = (name: keyof FormValues) =>
  FIELD_LABELS[name] ?? pageModule.options?.fields?.[name]?.label ?? name.replaceAll('_', ' ');

/** The toast for options that fail with no message of their own. */
function unsendableMessage(names: (keyof FormValues)[]): string {
  const what =
    names.length === 0
      ? 'Some options hold values'
      : `${new Intl.ListFormat('en', { type: 'conjunction' }).format(names.map(labelOf))} ${
          names.length === 1 ? 'holds a value' : 'hold values'
        }`;
  return `${what} that can’t be sent. Pick another preset, or Reset the options.`;
}

export interface OptionSetEditorHandle {
  /**
   * Run the schema over every option: show each field's message, open the sections that hold
   * one and focus the first; name in a toast any option that failed with no message of its own.
   * Resolves true when the options can be sent.
   */
  validate: () => Promise<boolean>;
}

interface OptionSetEditorProps {
  /** Called when options change (optional — used for auto-sync). */
  onOptionsChange?: (options: FormValues) => void;
  /** Lets the panel check the options before Process All sends them (`validate`). */
  ref?: Ref<OptionSetEditorHandle>;
}

export default function OptionSetEditor({ onOptionsChange, ref }: OptionSetEditorProps) {
  const { currentOptions, setOptions, resetOptions, fetchPresets } = useProcessingStore();
  const addToast = useNotificationsStore((s) => s.addToast);
  const [presetManagerOpen, setPresetManagerOpen] = useState(false);
  const [openSections, setOpenSections] = useState<Record<MessageSection, boolean>>({
    output: true,
    orientation: false,
    canvas: false,
    advanced: false,
  });
  const sectionProps = (section: MessageSection) => ({
    expanded: openSections[section],
    onChange: (_event: SyntheticEvent, expanded: boolean) =>
      setOpenSections((open) => ({ ...open, [section]: expanded })),
  });

  // Track whether a store update originated from this component's form
  // to prevent reset → watch → setOptions → reset infinite loop.
  const isSyncingToStore = useRef(false);

  const [resolver] = useState(() => zodResolver(optionsSchema()));
  // Each field is checked as it changes (the default, onSubmit, never checks: the form is never
  // submitted); Process All and Save as Preset check them all through `validate`.
  const { control, watch, reset, setValue, trigger, getFieldState, getValues, setFocus } =
    useForm<FormValues>({
      mode: 'onChange',
      resolver,
      defaultValues: currentOptions,
    });

  const validate = useCallback(async () => {
    if (await trigger()) return true;
    const values = getValues();
    const invalid = fieldOrder().filter((name) => getFieldState(name).invalid);
    const shown = invalid.filter((name) => isShown(name, values));
    const unshown = invalid.filter((name) => !isShown(name, values));
    if (shown.length > 0) {
      const sections = shown.flatMap((name) => SECTION_OF[name] ?? []);
      // Open them before focusing: a collapsed section's fields can't take the focus
      flushSync(() =>
        setOpenSections((open) => ({
          ...open,
          ...Object.fromEntries(sections.map((section) => [section, true])),
        })),
      );
      setFocus(shown[0]);
    }
    // Never a refusal with nothing on screen, and once: each click would queue the same toast
    // behind the last one (five clicks, 25 s of one message)
    if (unshown.length > 0 || shown.length === 0) {
      const message = unsendableMessage(unshown);
      if (useNotificationsStore.getState().toasts.at(-1)?.message !== message) {
        addToast({ message, severity: 'error' });
      }
    }
    return false;
  }, [trigger, getValues, getFieldState, setFocus, addToast]);

  useImperativeHandle(ref, () => ({ validate }), [validate]);

  const handleSaveAsPreset = async () => {
    // The dialog is modal, so the options it saves are the ones checked here
    if (await validate()) setPresetManagerOpen(true);
  };

  // Sync form when store options change externally (e.g. preset load).
  // Skip if WE caused the store update (via the watch subscription below).
  useEffect(() => {
    if (isSyncingToStore.current) {
      isSyncingToStore.current = false;
      return;
    }
    reset(currentOptions);
  }, [currentOptions, reset]);

  // Load presets on mount
  useEffect(() => {
    fetchPresets();
  }, [fetchPresets]);

  // Auto-sync form values to store when any field changes
  const stableOnOptionsChange = useRef(onOptionsChange);
  stableOnOptionsChange.current = onOptionsChange;

  const syncToStore = useCallback(
    (values: Partial<FormValues>) => {
      isSyncingToStore.current = true;
      setOptions(values as Partial<ProcessingOptions>);
      stableOnOptionsChange.current?.(values as FormValues);
    },
    [setOptions],
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/incompatible-library -- react-hook-form's watch() returns a subscription the React Compiler cannot memoize; usage is correct and unsubscribed on cleanup.
    const subscription = watch((values) => {
      syncToStore(values);
    });
    return () => subscription.unsubscribe();
  }, [watch, syncToStore]);

  const { FormAdvanced, FormSections } = pageModule;
  const form = { control, watch, setValue };

  const handleReset = () => {
    resetOptions();
    reset(defaultOptions());
  };

  // ── Active-count badges per section ─────────────────────────────
  // Counts how many fields in a section differ from their DEFAULT_OPTIONS value.
  const countActive = (keys: (keyof ProcessingOptions)[]) => {
    let count = 0;
    for (const key of keys) {
      const current: unknown = watch(key as never);
      const def: unknown = DEFAULT_OPTIONS[key];
      if (
        current !== def &&
        current !== null &&
        current !== '' &&
        current !== false &&
        current !== 0
      ) {
        count++;
      }
    }
    return count;
  };

  const sectionCounts = {
    output: countActive([
      'resize_mode',
      'target_width',
      'target_height',
      'output_format',
      'quality',
      'crop_mode',
      'crop_aspect_ratio',
      'resampling',
      'upscale_scale',
      'circle_crop',
    ]),
    // Not auto_orient: it has no control, and changes nothing in a job (every source is turned)
    orientation: countActive([
      'rotation_fixed',
      'rotation_angle',
      'flip_horizontal',
      'flip_vertical',
      'deskew',
    ]),
    exposure: countActive([
      'brightness',
      'contrast_adjust',
      'exposure_ev',
      'gamma',
      'shadows',
      'highlights',
      'auto_levels',
      'auto_contrast',
      'auto_white_balance',
      'histogram_equalization',
      'tone_curve_preset',
    ]),
    color: countActive([
      'saturation_adjust',
      'vibrance',
      'color_temperature',
      'tint_adjust',
      'color_profile',
    ]),
    sharpen: countActive([
      'sharpen_amount',
      'sharpen_radius',
      'clarity',
      'denoise_method',
      'denoise_strength',
    ]),
    lens: countActive([
      'dehaze',
      'lens_ca_removal',
      'lens_vignette_correction',
      'lens_distortion_correction',
      'purple_fringe_removal',
    ]),
    scan: countActive([
      'despeckle',
      'dust_scratch_removal',
      'moire_removal',
      'descreen',
      'auto_trim',
      'remove_color_cast',
      'restore_faded',
      'binarize',
      'invert_negative',
    ]),
    watermark: countActive(['watermark_text', 'border_width', 'aspect_ratio_pad', 'dpi']),
    advanced: countActive([
      'film_grain',
      'red_eye_removal',
      'deconvolution_sharpen',
      'content_dewarp',
      'optimize_file_size',
    ]),
  };

  const ActiveBadge = ({ count }: { count: number }) =>
    count > 0 ? (
      <Typography variant="caption" sx={{ color: 'text.accent', ml: 1 }}>
        {count} active
      </Typography>
    ) : null;

  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
      {/* Preset selector */}
      <PresetSelector />

      {/* ── Section 1: Output Format & Size ─────────────────────────── */}
      <Accordion
        {...sectionProps('output')}
        disableGutters
        elevation={0}
        sx={{
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          '&::before': { display: 'none' },
        }}
      >
        <AccordionSummary expandIcon={<ExpandMoreIcon />}>
          <Box sx={{ display: 'flex', alignItems: 'center' }}>
            <Typography variant="subtitle2">Output Format & Size</Typography>
            <ActiveBadge count={sectionCounts.output} />
          </Box>
        </AccordionSummary>
        <AccordionDetails sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 0 }}>
          {/* Resize mode */}
          <Controller
            name="resize_mode"
            control={control}
            render={({ field }) => (
              <FormControl fullWidth size="small">
                <InputLabel id="resize-mode-label">Resize Mode</InputLabel>
                <Select {...field} labelId="resize-mode-label" label="Resize Mode">
                  <MenuItem value="fit">Fit (maintain aspect ratio)</MenuItem>
                  <MenuItem value="fit_down">
                    Fit, never enlarge (a smaller image keeps its size)
                  </MenuItem>
                  <MenuItem value="fill">Fill (cover target area)</MenuItem>
                  <MenuItem value="exact">Exact (stretch to dimensions)</MenuItem>
                  <MenuItem value="percent">Percent (scale by percentage)</MenuItem>
                </Select>
              </FormControl>
            )}
          />

          {/* Target dimensions */}
          <Box sx={{ display: 'flex', gap: 2 }}>
            <Controller
              name="target_width"
              control={control}
              render={({ field, fieldState }) => (
                <TextField
                  label="Width"
                  type="number"
                  size="small"
                  fullWidth
                  name={field.name}
                  inputRef={field.ref}
                  onBlur={field.onBlur}
                  value={field.value ?? ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    field.onChange(val === '' ? null : Number(val));
                  }}
                  error={!!fieldState.error}
                  helperText={fieldState.error?.message}
                  slotProps={{ htmlInput: { min: 1, max: 8192 } }}
                />
              )}
            />
            <Controller
              name="target_height"
              control={control}
              render={({ field, fieldState }) => (
                <TextField
                  label="Height"
                  type="number"
                  size="small"
                  fullWidth
                  name={field.name}
                  inputRef={field.ref}
                  onBlur={field.onBlur}
                  value={field.value ?? ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    field.onChange(val === '' ? null : Number(val));
                  }}
                  error={!!fieldState.error}
                  helperText={fieldState.error?.message}
                  slotProps={{ htmlInput: { min: 1, max: 8192 } }}
                />
              )}
            />
          </Box>

          {/* A preset's circle crop has no control, so say it is on and what drops it */}
          {watch('circle_crop') && (
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              Circle crop (from the preset): the output is the centered circle. Reset or another
              preset drops it.
            </Typography>
          )}

          {/* Output format */}
          <Controller
            name="output_format"
            control={control}
            render={({ field }) => (
              <FormControl fullWidth size="small">
                <InputLabel id="format-label">Output Format</InputLabel>
                <Select {...field} labelId="format-label" label="Output Format">
                  <MenuItem value="jpeg">JPEG</MenuItem>
                  <MenuItem value="png">PNG</MenuItem>
                  <MenuItem value="webp">WebP</MenuItem>
                  <MenuItem value="avif">AVIF</MenuItem>
                </Select>
              </FormControl>
            )}
          />

          {/* Quality slider */}
          <Controller
            name="quality"
            control={control}
            render={({ field }) => (
              <Box>
                <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                  Quality: {field.value}
                </Typography>
                <Slider
                  value={field.value}
                  onChange={(_, val) => field.onChange(val as number)}
                  min={1}
                  max={100}
                  step={1}
                  valueLabelDisplay="auto"
                  size="small"
                />
              </Box>
            )}
          />

          {/* Crop mode */}
          <Controller
            name="crop_mode"
            control={control}
            // The ratio's rule depends on the mode: Aspect Ratio needs one, None clears its message
            rules={{ deps: ['crop_aspect_ratio'] }}
            render={({ field }) => (
              <FormControl fullWidth size="small">
                <InputLabel id="crop-label">Crop Mode</InputLabel>
                <Select
                  {...field}
                  value={field.value ?? ''}
                  onChange={(e) =>
                    field.onChange((e.target.value as string) === '' ? null : e.target.value)
                  }
                  labelId="crop-label"
                  label="Crop Mode"
                >
                  <MenuItem value="">None</MenuItem>
                  <MenuItem value="aspect_ratio">Aspect Ratio</MenuItem>
                </Select>
              </FormControl>
            )}
          />
          {watch('crop_mode') === 'aspect_ratio' && (
            <Controller
              name="crop_aspect_ratio"
              control={control}
              render={({ field: { ref, ...field }, fieldState }) => (
                <TextField
                  {...field}
                  inputRef={ref}
                  label="Crop Ratio"
                  placeholder="16:9"
                  size="small"
                  fullWidth
                  required
                  error={!!fieldState.error}
                  helperText={fieldState.error?.message ?? CROP_RATIO_HINT}
                />
              )}
            />
          )}

          {/* Resampling method */}
          <Controller
            name="resampling"
            control={control}
            render={({ field }) => (
              <FormControl fullWidth size="small">
                <InputLabel id="resampling-label">Resampling Method</InputLabel>
                <Select {...field} labelId="resampling-label" label="Resampling Method">
                  <MenuItem value="lanczos">Lanczos</MenuItem>
                  <MenuItem value="bicubic">Bicubic</MenuItem>
                  <MenuItem value="bilinear">Bilinear</MenuItem>
                  <MenuItem value="nearest">Nearest Neighbor</MenuItem>
                </Select>
              </FormControl>
            )}
          />

          {/* Upscale (Real-ESRGAN), after the resize */}
          <Controller
            name="upscale_scale"
            control={control}
            render={({ field }) => (
              <FormControl fullWidth size="small">
                <InputLabel id="upscale-label">Upscale</InputLabel>
                <Select
                  {...field}
                  value={field.value ?? ''}
                  onChange={(event) =>
                    field.onChange(
                      String(event.target.value) === '' ? null : Number(event.target.value),
                    )
                  }
                  labelId="upscale-label"
                  label="Upscale"
                >
                  <MenuItem value="">Off</MenuItem>
                  <MenuItem value={2}>2x</MenuItem>
                  <MenuItem value={3}>3x</MenuItem>
                  <MenuItem value={4}>4x</MenuItem>
                </Select>
                <FormHelperText>
                  Real-ESRGAN, after the resize. Slow: a 1024 px image takes minutes.
                </FormHelperText>
              </FormControl>
            )}
          />
        </AccordionDetails>
      </Accordion>

      {/* ── Section 2: Orientation & Geometry ────────────────────────── */}
      <Accordion
        {...sectionProps('orientation')}
        disableGutters
        elevation={0}
        sx={{
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          '&::before': { display: 'none' },
        }}
      >
        <AccordionSummary expandIcon={<ExpandMoreIcon />}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <RotateRightIcon fontSize="small" color="action" />
            <Typography variant="subtitle2">Orientation & Geometry</Typography>
            <ActiveBadge count={sectionCounts.orientation} />
          </Box>
        </AccordionSummary>
        <AccordionDetails sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 0 }}>
          {/* No Auto-orient switch: every job turns each image upright first (processing.md, "Output
              is always upright"), so the option did nothing. A preset's auto_orient still loads and
              goes out as it was. */}
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            Every image is turned upright from its EXIF orientation first. The rotation and flips
            below apply to the upright image.
          </Typography>
          <Controller
            name="rotation_fixed"
            control={control}
            render={({ field }) => (
              <FormControl fullWidth size="small">
                <InputLabel id="fixed-rotation-label">Fixed Rotation</InputLabel>
                <Select labelId="fixed-rotation-label" {...field} label="Fixed Rotation">
                  <MenuItem value="">None</MenuItem>
                  <MenuItem value="90">90° CW</MenuItem>
                  <MenuItem value="180">180°</MenuItem>
                  <MenuItem value="270">270° CW (90° CCW)</MenuItem>
                </Select>
              </FormControl>
            )}
          />
          <Controller
            name="rotation_angle"
            control={control}
            render={({ field, fieldState }) => (
              <TextField
                label="Arbitrary Rotation (degrees)"
                type="number"
                size="small"
                fullWidth
                name={field.name}
                inputRef={field.ref}
                onBlur={field.onBlur}
                value={field.value ?? ''}
                onChange={(e) =>
                  field.onChange(e.target.value === '' ? null : Number(e.target.value))
                }
                slotProps={{ htmlInput: { min: -360, max: 360, step: 0.1 } }}
                error={!!fieldState.error}
                helperText={fieldState.error?.message ?? 'Positive = counter-clockwise'}
              />
            )}
          />
          <Box sx={{ display: 'flex', gap: 2 }}>
            <Controller
              name="flip_horizontal"
              control={control}
              render={({ field }) => (
                <FormControlLabel
                  control={
                    <Switch
                      checked={field.value}
                      onChange={(e) => field.onChange(e.target.checked)}
                      size="small"
                    />
                  }
                  label={<Typography variant="body2">Flip Horizontal</Typography>}
                  sx={{ ml: 0 }}
                />
              )}
            />
            <Controller
              name="flip_vertical"
              control={control}
              render={({ field }) => (
                <FormControlLabel
                  control={
                    <Switch
                      checked={field.value}
                      onChange={(e) => field.onChange(e.target.checked)}
                      size="small"
                    />
                  }
                  label={<Typography variant="body2">Flip Vertical</Typography>}
                  sx={{ ml: 0 }}
                />
              )}
            />
          </Box>
          <Controller
            name="deskew"
            control={control}
            render={({ field }) => (
              <Tooltip
                title="Auto-detect and correct image tilt using line detection"
                placement="left"
                arrow
              >
                <FormControlLabel
                  control={
                    <Switch
                      checked={field.value}
                      onChange={(e) => field.onChange(e.target.checked)}
                      size="small"
                    />
                  }
                  label={<Typography variant="body2">Auto-Deskew / Straighten</Typography>}
                  sx={{ ml: 0 }}
                />
              </Tooltip>
            )}
          />
        </AccordionDetails>
      </Accordion>

      {/* ── Section 3: Exposure & Tone ─────────────────────────────── */}
      <Accordion
        disableGutters
        elevation={0}
        sx={{
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          '&::before': { display: 'none' },
        }}
      >
        <AccordionSummary expandIcon={<ExpandMoreIcon />}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <TuneIcon fontSize="small" color="action" />
            <Typography variant="subtitle2">Exposure & Tone</Typography>
            <ActiveBadge count={sectionCounts.exposure} />
          </Box>
        </AccordionSummary>
        <AccordionDetails sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 0 }}>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <Controller
              name="auto_levels"
              control={control}
              render={({ field }) => (
                <FormControlLabel
                  control={
                    <Switch
                      checked={field.value}
                      onChange={(e) => field.onChange(e.target.checked)}
                      size="small"
                    />
                  }
                  label={<Typography variant="body2">Auto Levels</Typography>}
                  sx={{ ml: 0 }}
                />
              )}
            />
            <Controller
              name="auto_contrast"
              control={control}
              render={({ field }) => (
                <FormControlLabel
                  control={
                    <Switch
                      checked={field.value}
                      onChange={(e) => field.onChange(e.target.checked)}
                      size="small"
                    />
                  }
                  label={<Typography variant="body2">Auto Contrast</Typography>}
                  sx={{ ml: 0 }}
                />
              )}
            />
            <Controller
              name="auto_white_balance"
              control={control}
              render={({ field }) => (
                <FormControlLabel
                  control={
                    <Switch
                      checked={field.value}
                      onChange={(e) => field.onChange(e.target.checked)}
                      size="small"
                    />
                  }
                  label={<Typography variant="body2">Auto White Balance</Typography>}
                  sx={{ ml: 0 }}
                />
              )}
            />
            <Controller
              name="histogram_equalization"
              control={control}
              render={({ field }) => (
                <FormControlLabel
                  control={
                    <Switch
                      checked={field.value}
                      onChange={(e) => field.onChange(e.target.checked)}
                      size="small"
                    />
                  }
                  label={<Typography variant="body2">Histogram Equalize</Typography>}
                  sx={{ ml: 0 }}
                />
              )}
            />
          </Box>
          <Controller
            name="brightness"
            control={control}
            render={({ field }) => (
              <Box>
                <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                  Brightness: {field.value ?? 0}
                </Typography>
                <Slider
                  value={field.value ?? 0}
                  onChange={(_, val) => field.onChange(val === 0 ? null : val)}
                  min={-100}
                  max={100}
                  size="small"
                  valueLabelDisplay="auto"
                />
              </Box>
            )}
          />
          <Controller
            name="contrast_adjust"
            control={control}
            render={({ field }) => (
              <Box>
                <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                  Contrast: {field.value ?? 0}
                </Typography>
                <Slider
                  value={field.value ?? 0}
                  onChange={(_, val) => field.onChange(val === 0 ? null : val)}
                  min={-100}
                  max={100}
                  size="small"
                  valueLabelDisplay="auto"
                />
              </Box>
            )}
          />
          <Controller
            name="exposure_ev"
            control={control}
            render={({ field }) => (
              <Box>
                <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                  Exposure: {field.value ?? 0} EV
                </Typography>
                <Slider
                  value={field.value ?? 0}
                  onChange={(_, val) => field.onChange(val === 0 ? null : val)}
                  min={-5}
                  max={5}
                  step={0.1}
                  size="small"
                  valueLabelDisplay="auto"
                />
              </Box>
            )}
          />
          <Controller
            name="gamma"
            control={control}
            render={({ field }) => (
              <Box>
                <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                  Gamma: {field.value ?? 1.0}
                </Typography>
                <Slider
                  value={field.value ?? 1.0}
                  onChange={(_, val) => field.onChange(val === 1.0 ? null : val)}
                  min={0.1}
                  max={5.0}
                  step={0.05}
                  size="small"
                  valueLabelDisplay="auto"
                />
              </Box>
            )}
          />
          <Controller
            name="shadows"
            control={control}
            render={({ field }) => (
              <Box>
                <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                  Shadows: {field.value ?? 0}
                </Typography>
                <Slider
                  value={field.value ?? 0}
                  onChange={(_, val) => field.onChange(val === 0 ? null : val)}
                  min={-100}
                  max={100}
                  size="small"
                  valueLabelDisplay="auto"
                />
              </Box>
            )}
          />
          <Controller
            name="highlights"
            control={control}
            render={({ field }) => (
              <Box>
                <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                  Highlights: {field.value ?? 0}
                </Typography>
                <Slider
                  value={field.value ?? 0}
                  onChange={(_, val) => field.onChange(val === 0 ? null : val)}
                  min={-100}
                  max={100}
                  size="small"
                  valueLabelDisplay="auto"
                />
              </Box>
            )}
          />
          <Controller
            name="tone_curve_preset"
            control={control}
            render={({ field }) => (
              <FormControl fullWidth size="small">
                <InputLabel id="tone-curve-preset-label">Tone Curve Preset</InputLabel>
                <Select labelId="tone-curve-preset-label" {...field} label="Tone Curve Preset">
                  <MenuItem value="">None</MenuItem>
                  <MenuItem value="s_curve">S-Curve (boost contrast)</MenuItem>
                  <MenuItem value="brighten_shadows">Brighten Shadows</MenuItem>
                  <MenuItem value="darken_highlights">Darken Highlights</MenuItem>
                  <MenuItem value="high_contrast">High Contrast</MenuItem>
                  <MenuItem value="low_contrast">Low Contrast</MenuItem>
                </Select>
              </FormControl>
            )}
          />
        </AccordionDetails>
      </Accordion>

      {/* ── Section 4: Color ───────────────────────────────────────── */}
      <Accordion
        disableGutters
        elevation={0}
        sx={{
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          '&::before': { display: 'none' },
        }}
      >
        <AccordionSummary expandIcon={<ExpandMoreIcon />}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <PaletteIcon fontSize="small" color="action" />
            <Typography variant="subtitle2">Color</Typography>
            <ActiveBadge count={sectionCounts.color} />
          </Box>
        </AccordionSummary>
        <AccordionDetails sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 0 }}>
          <Controller
            name="saturation_adjust"
            control={control}
            render={({ field }) => (
              <Box>
                <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                  Saturation: {field.value ?? 0}
                </Typography>
                <Slider
                  value={field.value ?? 0}
                  onChange={(_, val) => field.onChange(val === 0 ? null : val)}
                  min={-100}
                  max={100}
                  size="small"
                  valueLabelDisplay="auto"
                />
              </Box>
            )}
          />
          <Controller
            name="vibrance"
            control={control}
            render={({ field }) => (
              <Box>
                <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                  Vibrance: {field.value ?? 0}
                </Typography>
                <Slider
                  value={field.value ?? 0}
                  onChange={(_, val) => field.onChange(val === 0 ? null : val)}
                  min={-100}
                  max={100}
                  size="small"
                  valueLabelDisplay="auto"
                />
              </Box>
            )}
          />
          <Controller
            name="color_temperature"
            control={control}
            render={({ field }) => (
              <Box>
                <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                  Temperature: {field.value ?? 0} (cool ← → warm)
                </Typography>
                <Slider
                  value={field.value ?? 0}
                  onChange={(_, val) => field.onChange(val === 0 ? null : val)}
                  min={-100}
                  max={100}
                  size="small"
                  valueLabelDisplay="auto"
                />
              </Box>
            )}
          />
          <Controller
            name="tint_adjust"
            control={control}
            render={({ field }) => (
              <Box>
                <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                  Tint: {field.value ?? 0} (green ← → magenta)
                </Typography>
                <Slider
                  value={field.value ?? 0}
                  onChange={(_, val) => field.onChange(val === 0 ? null : val)}
                  min={-100}
                  max={100}
                  size="small"
                  valueLabelDisplay="auto"
                />
              </Box>
            )}
          />
          <Controller
            name="color_profile"
            control={control}
            render={({ field }) => (
              <FormControl fullWidth size="small">
                <InputLabel id="color-profile-label">Color Profile</InputLabel>
                <Select labelId="color-profile-label" {...field} label="Color Profile">
                  <MenuItem value="">None</MenuItem>
                  <MenuItem value="srgb">sRGB</MenuItem>
                  <MenuItem value="display_p3">Display P3</MenuItem>
                  <MenuItem value="adobe_rgb">Adobe RGB</MenuItem>
                </Select>
              </FormControl>
            )}
          />
        </AccordionDetails>
      </Accordion>

      {/* ── Section 5: Sharpening & Noise Reduction ────────────────── */}
      <Accordion
        disableGutters
        elevation={0}
        sx={{
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          '&::before': { display: 'none' },
        }}
      >
        <AccordionSummary expandIcon={<ExpandMoreIcon />}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <DeblurIcon fontSize="small" color="action" />
            <Typography variant="subtitle2">Sharpening & Noise Reduction</Typography>
            <ActiveBadge count={sectionCounts.sharpen} />
          </Box>
        </AccordionSummary>
        <AccordionDetails sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 0 }}>
          <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600 }}>
            Sharpening
          </Typography>
          <Controller
            name="sharpen_amount"
            control={control}
            render={({ field }) => (
              <Box>
                <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                  Sharpen Amount: {field.value ?? 0}
                </Typography>
                <Slider
                  value={field.value ?? 0}
                  onChange={(_, val) => field.onChange(val === 0 ? null : val)}
                  min={0}
                  max={500}
                  size="small"
                  valueLabelDisplay="auto"
                />
              </Box>
            )}
          />
          <Controller
            name="sharpen_radius"
            control={control}
            render={({ field }) => (
              <Box>
                <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                  Sharpen Radius: {field.value ?? 2.0}px
                </Typography>
                <Slider
                  value={field.value ?? 2.0}
                  onChange={(_, val) => field.onChange(val === 2.0 ? null : val)}
                  min={0.1}
                  max={50}
                  step={0.1}
                  size="small"
                  valueLabelDisplay="auto"
                />
              </Box>
            )}
          />
          <Controller
            name="clarity"
            control={control}
            render={({ field }) => (
              <Box>
                <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                  Clarity (local contrast): {field.value ?? 0}
                </Typography>
                <Slider
                  value={field.value ?? 0}
                  onChange={(_, val) => field.onChange(val === 0 ? null : val)}
                  min={-100}
                  max={100}
                  size="small"
                  valueLabelDisplay="auto"
                />
              </Box>
            )}
          />
          <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600, mt: 1 }}>
            Noise Reduction
          </Typography>
          <Controller
            name="denoise_method"
            control={control}
            render={({ field }) => (
              <FormControl fullWidth size="small">
                <InputLabel id="denoise-method-label">Denoise Method</InputLabel>
                <Select labelId="denoise-method-label" {...field} label="Denoise Method">
                  <MenuItem value="">None</MenuItem>
                  <MenuItem value="bilateral">Bilateral (fast, edge-preserving)</MenuItem>
                  <MenuItem value="nlm">Non-Local Means (best quality, slow)</MenuItem>
                  <MenuItem value="gaussian">Gaussian (fast, blunt)</MenuItem>
                  <MenuItem value="median">Median (impulse noise)</MenuItem>
                  <MenuItem value="wavelet">Wavelet (structured noise)</MenuItem>
                  <MenuItem value="tv">Total Variation (sharp edges)</MenuItem>
                </Select>
              </FormControl>
            )}
          />
          {watch('denoise_method') && (
            <Controller
              name="denoise_strength"
              control={control}
              render={({ field }) => (
                <Box>
                  <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                    Denoise Strength: {field.value ?? 50}
                  </Typography>
                  <Slider
                    value={field.value ?? 50}
                    onChange={(_, val) => field.onChange(val as number)}
                    min={0}
                    max={100}
                    size="small"
                    valueLabelDisplay="auto"
                  />
                </Box>
              )}
            />
          )}
        </AccordionDetails>
      </Accordion>

      {/* ── Section 6: Lens Corrections ────────────────────────────── */}
      <Accordion
        disableGutters
        elevation={0}
        sx={{
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          '&::before': { display: 'none' },
        }}
      >
        <AccordionSummary expandIcon={<ExpandMoreIcon />}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <AutoFixHighIcon fontSize="small" color="action" />
            <Typography variant="subtitle2">Lens Corrections</Typography>
            <ActiveBadge count={sectionCounts.lens} />
          </Box>
        </AccordionSummary>
        <AccordionDetails sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 0 }}>
          <Controller
            name="dehaze"
            control={control}
            render={({ field }) => (
              <Tooltip
                title="Remove atmospheric haze using Dark Channel Prior algorithm"
                placement="left"
                arrow
              >
                <FormControlLabel
                  control={
                    <Switch
                      checked={field.value}
                      onChange={(e) => field.onChange(e.target.checked)}
                      size="small"
                    />
                  }
                  label={<Typography variant="body2">Dehaze</Typography>}
                  sx={{ ml: 0 }}
                />
              </Tooltip>
            )}
          />
          <Controller
            name="lens_ca_removal"
            control={control}
            render={({ field }) => (
              <Tooltip
                title="Remove color fringing at edges caused by lens dispersion"
                placement="left"
                arrow
              >
                <FormControlLabel
                  control={
                    <Switch
                      checked={field.value}
                      onChange={(e) => field.onChange(e.target.checked)}
                      size="small"
                    />
                  }
                  label={<Typography variant="body2">Chromatic Aberration Removal</Typography>}
                  sx={{ ml: 0 }}
                />
              </Tooltip>
            )}
          />
          <Controller
            name="lens_vignette_correction"
            control={control}
            render={({ field }) => (
              <Tooltip title="Compensate for lens corner darkening" placement="left" arrow>
                <FormControlLabel
                  control={
                    <Switch
                      checked={field.value}
                      onChange={(e) => field.onChange(e.target.checked)}
                      size="small"
                    />
                  }
                  label={<Typography variant="body2">Vignette Correction</Typography>}
                  sx={{ ml: 0 }}
                />
              </Tooltip>
            )}
          />
          <Controller
            name="lens_distortion_correction"
            control={control}
            render={({ field }) => (
              <Tooltip title="Correct barrel or pincushion lens distortion" placement="left" arrow>
                <FormControlLabel
                  control={
                    <Switch
                      checked={field.value}
                      onChange={(e) => field.onChange(e.target.checked)}
                      size="small"
                    />
                  }
                  label={<Typography variant="body2">Distortion Correction</Typography>}
                  sx={{ ml: 0 }}
                />
              </Tooltip>
            )}
          />
          <Controller
            name="purple_fringe_removal"
            control={control}
            render={({ field }) => (
              <Tooltip title="Remove purple blooming at high-contrast edges" placement="left" arrow>
                <FormControlLabel
                  control={
                    <Switch
                      checked={field.value}
                      onChange={(e) => field.onChange(e.target.checked)}
                      size="small"
                    />
                  }
                  label={<Typography variant="body2">Purple Fringe Removal</Typography>}
                  sx={{ ml: 0 }}
                />
              </Tooltip>
            )}
          />
        </AccordionDetails>
      </Accordion>

      {/* ── Section 7: Scan Fixes ──────────────────────────────────── */}
      <Accordion
        disableGutters
        elevation={0}
        sx={{
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          '&::before': { display: 'none' },
        }}
      >
        <AccordionSummary expandIcon={<ExpandMoreIcon />}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <ScannerIcon fontSize="small" color="action" />
            <Typography variant="subtitle2">Scan & Document Fixes</Typography>
            <ActiveBadge count={sectionCounts.scan} />
          </Box>
        </AccordionSummary>
        <AccordionDetails sx={{ display: 'flex', flexDirection: 'column', gap: 1, pt: 0 }}>
          {[
            {
              key: 'despeckle' as const,
              label: 'Despeckle',
              tip: 'Remove speckle noise from scans',
            },
            {
              key: 'dust_scratch_removal' as const,
              label: 'Dust & Scratch Removal',
              tip: 'Remove small artifacts',
            },
            {
              key: 'moire_removal' as const,
              label: 'Moiré Removal',
              tip: 'Remove interference patterns from scanning printed material',
            },
            {
              key: 'descreen' as const,
              label: 'Descreen',
              tip: 'Remove halftone dot pattern from printed images',
            },
            {
              key: 'auto_trim' as const,
              label: 'Auto-Trim Borders',
              tip: 'Remove scanner bed / white margins',
            },
            {
              key: 'remove_color_cast' as const,
              label: 'Remove Color Cast',
              tip: 'Fix yellow/brown/cyan cast from aged photos',
            },
            {
              key: 'restore_faded' as const,
              label: 'Restore Faded',
              tip: 'Recover contrast and color from faded scans',
            },
            {
              key: 'binarize' as const,
              label: 'Binarize (B&W)',
              tip: 'Convert to clean black & white for text documents',
            },
            {
              key: 'invert_negative' as const,
              label: 'Invert Negative',
              tip: 'Invert color negative for film scanning',
            },
          ].map((opt) => (
            <Controller
              key={opt.key}
              name={opt.key}
              control={control}
              render={({ field }) => (
                <Tooltip title={opt.tip} placement="left" arrow>
                  <FormControlLabel
                    control={
                      <Switch
                        checked={field.value}
                        onChange={(e) => field.onChange(e.target.checked)}
                        size="small"
                      />
                    }
                    label={<Typography variant="body2">{opt.label}</Typography>}
                    sx={{ ml: 0, display: 'flex', width: '100%' }}
                  />
                </Tooltip>
              )}
            />
          ))}
        </AccordionDetails>
      </Accordion>

      {/* ── Section 8: Watermark & Canvas ──────────────────────────── */}
      <Accordion
        {...sectionProps('canvas')}
        disableGutters
        elevation={0}
        sx={{
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          '&::before': { display: 'none' },
        }}
      >
        <AccordionSummary expandIcon={<ExpandMoreIcon />}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <BrandingWatermarkIcon fontSize="small" color="action" />
            <Typography variant="subtitle2">Watermark & Canvas</Typography>
            <ActiveBadge count={sectionCounts.watermark} />
          </Box>
        </AccordionSummary>
        <AccordionDetails sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 0 }}>
          <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600 }}>
            Text Watermark
          </Typography>
          <Controller
            name="watermark_text"
            control={control}
            render={({ field }) => (
              <TextField label="Watermark Text" size="small" fullWidth {...field} />
            )}
          />
          {watch('watermark_text') && (
            <>
              <Controller
                name="watermark_position"
                control={control}
                render={({ field }) => (
                  <FormControl fullWidth size="small">
                    <InputLabel id="position-label">Position</InputLabel>
                    <Select labelId="position-label" {...field} label="Position">
                      <MenuItem value="center">Center</MenuItem>
                      <MenuItem value="top_left">Top Left</MenuItem>
                      <MenuItem value="top_right">Top Right</MenuItem>
                      <MenuItem value="top_center">Top Center</MenuItem>
                      <MenuItem value="bottom_left">Bottom Left</MenuItem>
                      <MenuItem value="bottom_right">Bottom Right</MenuItem>
                      <MenuItem value="bottom_center">Bottom Center</MenuItem>
                    </Select>
                  </FormControl>
                )}
              />
              <Controller
                name="watermark_opacity"
                control={control}
                render={({ field }) => (
                  <Box>
                    <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                      Opacity: {field.value ?? 0.5}
                    </Typography>
                    <Slider
                      value={field.value ?? 0.5}
                      onChange={(_, val) => field.onChange(val as number)}
                      min={0}
                      max={1}
                      step={0.05}
                      size="small"
                      valueLabelDisplay="auto"
                    />
                  </Box>
                )}
              />
            </>
          )}
          <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600, mt: 1 }}>
            Border & Canvas
          </Typography>
          <Controller
            name="border_width"
            control={control}
            render={({ field, fieldState }) => (
              <TextField
                label="Border Width (px)"
                type="number"
                size="small"
                fullWidth
                name={field.name}
                inputRef={field.ref}
                onBlur={field.onBlur}
                value={field.value ?? ''}
                onChange={(e) =>
                  field.onChange(e.target.value === '' ? null : Number(e.target.value))
                }
                slotProps={{ htmlInput: { min: 0, max: 500 } }}
                error={!!fieldState.error}
                helperText={fieldState.error?.message}
              />
            )}
          />
          <Controller
            name="aspect_ratio_pad"
            control={control}
            render={({ field }) => (
              <FormControl fullWidth size="small">
                <InputLabel id="aspect-ratio-padding-label">Aspect Ratio Padding</InputLabel>
                <Select
                  labelId="aspect-ratio-padding-label"
                  {...field}
                  label="Aspect Ratio Padding"
                >
                  <MenuItem value="">None</MenuItem>
                  <MenuItem value="1:1">1:1 (Square)</MenuItem>
                  <MenuItem value="4:3">4:3</MenuItem>
                  <MenuItem value="3:2">3:2</MenuItem>
                  <MenuItem value="16:9">16:9 (Widescreen)</MenuItem>
                  <MenuItem value="9:16">9:16 (Vertical)</MenuItem>
                  <MenuItem value="3:4">3:4 (Portrait)</MenuItem>
                </Select>
              </FormControl>
            )}
          />
          <Controller
            name="dpi"
            control={control}
            render={({ field, fieldState }) => (
              <TextField
                label="DPI / PPI"
                type="number"
                size="small"
                fullWidth
                name={field.name}
                inputRef={field.ref}
                onBlur={field.onBlur}
                value={field.value ?? ''}
                onChange={(e) =>
                  field.onChange(e.target.value === '' ? null : Number(e.target.value))
                }
                slotProps={{ htmlInput: { min: 1, max: 4800 } }}
                error={!!fieldState.error}
                helperText={fieldState.error?.message ?? 'Metadata only — does not resample pixels'}
              />
            )}
          />
        </AccordionDetails>
      </Accordion>

      {/* ── Section 9: Advanced Operations ──────────────────────────── */}
      <Accordion
        {...sectionProps('advanced')}
        disableGutters
        elevation={0}
        sx={{
          border: 1,
          borderColor: 'divider',
          borderRadius: 1,
          '&::before': { display: 'none' },
        }}
      >
        <AccordionSummary expandIcon={<ExpandMoreIcon />}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <AutoFixHighIcon fontSize="small" color="action" />
            <Typography variant="subtitle2">Advanced Operations</Typography>
            <ActiveBadge count={sectionCounts.advanced} />
          </Box>
        </AccordionSummary>
        <AccordionDetails sx={{ display: 'flex', flexDirection: 'column', gap: 1, pt: 0 }}>
          {/* Background removal and replacement stay hidden: the engine accepts neither. */}
          {[
            {
              key: 'film_grain' as const,
              label: 'Film Grain',
              tip: 'Add photographic film grain effect',
            },
            {
              key: 'red_eye_removal' as const,
              label: 'Red-Eye Removal',
              tip: 'Detect and correct flash red-eye',
            },
            {
              key: 'deconvolution_sharpen' as const,
              label: 'Deconvolution Sharpen',
              tip: 'Reverse optical blur (deblur)',
            },
            {
              key: 'content_dewarp' as const,
              label: 'Content Dewarp',
              tip: 'Correct page curvature from book scans',
            },
            {
              key: 'optimize_file_size' as const,
              label: 'Optimize File Size',
              tip: 'Binary-search quality to hit target size',
            },
          ].map((opt) => (
            <Controller
              key={opt.key}
              name={opt.key}
              control={control}
              // On, the size target needs a size; off, its message goes
              rules={
                opt.key === 'optimize_file_size' ? { deps: ['optimize_target_bytes'] } : undefined
              }
              render={({ field }) => (
                <Tooltip title={opt.tip} placement="left" arrow>
                  <FormControlLabel
                    control={
                      <Switch
                        checked={field.value}
                        onChange={(e) => field.onChange(e.target.checked)}
                        size="small"
                      />
                    }
                    label={<Typography variant="body2">{opt.label}</Typography>}
                    sx={{ ml: 0, display: 'flex', width: '100%' }}
                  />
                </Tooltip>
              )}
            />
          ))}
          {watch('film_grain') && (
            <Controller
              name="film_grain_intensity"
              control={control}
              render={({ field }) => (
                <Box sx={{ pl: 4 }}>
                  <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                    Intensity: {field.value ?? 25}
                  </Typography>
                  <Slider
                    value={field.value ?? 25}
                    onChange={(_, val) => field.onChange(val as number)}
                    min={0}
                    max={100}
                    size="small"
                    valueLabelDisplay="auto"
                  />
                </Box>
              )}
            />
          )}
          {watch('content_dewarp') && (
            <Controller
              name="content_dewarp_strength"
              control={control}
              render={({ field }) => (
                <Box sx={{ pl: 4 }}>
                  <Typography variant="body2" gutterBottom sx={{ color: 'text.secondary' }}>
                    Strength: {field.value ?? 50}
                  </Typography>
                  <Slider
                    value={field.value ?? 50}
                    onChange={(_, val) => field.onChange(val as number)}
                    min={0}
                    max={100}
                    size="small"
                    valueLabelDisplay="auto"
                  />
                </Box>
              )}
            />
          )}
          {watch('optimize_file_size') && (
            <Controller
              name="optimize_target_bytes"
              control={control}
              // The API takes whole bytes, 1,024 to 50,000,000. The field shows kilobytes to three
              // places, so what was typed reads back as typed (it used to round 1.5 to 2).
              render={({ field, fieldState }) => (
                <TextField
                  label="Target Size (KB)"
                  type="number"
                  size="small"
                  fullWidth
                  required
                  sx={{ pl: 4 }}
                  name={field.name}
                  inputRef={field.ref}
                  onBlur={field.onBlur}
                  value={field.value === null ? '' : Math.round((field.value / 1024) * 1000) / 1000}
                  onChange={(e) =>
                    field.onChange(
                      e.target.value === '' ? null : Math.round(Number(e.target.value) * 1024),
                    )
                  }
                  slotProps={{ htmlInput: { min: 1, max: 48828 } }}
                  error={!!fieldState.error}
                  helperText={fieldState.error?.message ?? 'JPEG, WebP and AVIF'}
                />
              )}
            />
          )}
          {FormAdvanced && <FormAdvanced form={form} />}
        </AccordionDetails>
      </Accordion>

      {FormSections && <FormSections form={form} />}

      {/* ── Actions ───────────────────────────────────────────────── */}
      <Box sx={{ display: 'flex', gap: 1 }}>
        <Button
          variant="outlined"
          size="small"
          startIcon={<SaveIcon />}
          onClick={handleSaveAsPreset}
        >
          Save as Preset
        </Button>
        <Button variant="text" size="small" startIcon={<RestartAltIcon />} onClick={handleReset}>
          Reset
        </Button>
      </Box>

      <PresetManager open={presetManagerOpen} onClose={() => setPresetManagerOpen(false)} />
    </Box>
  );
}
