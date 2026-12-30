// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The processing options: the preset's and the new job's
// validation, the option tables both share, and the snapshot a job freezes. Presets and inline jobs refuse the same
// values: one table of formats and ranges, one set of validators.
import { z } from 'zod';
import { HttpError } from '@imageprep/contract';
import type { Db } from '@imageprep/db';
import { FieldErrors, parse, type ActiveOrg } from '@imageprep/http';
import { uuidOut } from '@imageprep/library-api';
import { COLOUR_SPACES, parseAspectRatio, StepError } from '@imageprep/pixels';
import { inChunks } from './chunks.js';
import {
  bound,
  invalid,
  Invalid,
  jsonTypeName,
  runFields,
  type Bound,
  type FieldKind,
  type FieldSpec,
} from './options-fields.js';
import type { OptionField, OptionPart, OptionValues } from './option-parts.js';
import { presetReader, type PresetRow } from './preset-json.js';

export const UPSCALE_SCALES = [2, 3, 4] as const;
export const OUTPUT_FORMATS = ['jpeg', 'png', 'webp', 'avif'] as const;
/** `ProcessingPreset.ResizeMode`, `Resampling`, `CropMode`. */
export const RESIZE_MODES = ['fit', 'fit_down', 'fill', 'exact', 'percent'] as const;
export const RESAMPLINGS = ['lanczos', 'bicubic', 'bilinear', 'nearest'] as const;
export const CROP_MODES = ['none', 'aspect_ratio'] as const;
/** The numeric options, bounded the same way in presets and jobs. */
export const OPTION_RANGES: Readonly<Record<string, readonly [number, number]>> = {
  target_width: [1, 8192],
  target_height: [1, 8192],
  rotation_angle: [-360, 360],
  border_width: [0, 500],
  dpi: [1, 4800],
};
export const DECONVOLUTION_METHODS = ['wiener', 'rl'] as const;
/** Preset fields neither a preset nor a job accepts (hidden until a background-removal model ships). */
export const NOT_EXPOSED = [
  'background_removal',
  'background_replacement',
  'background_color',
  'background_blur_radius',
] as const;

/** The engine's own options, in the snapshot's order (also the preset's field order); a module's come after them. */
export const OPTION_FIELDS = [
  'target_width',
  'target_height',
  'output_format',
  'quality',
  'resize_mode',
  'resampling',
  'crop_mode',
  'crop_aspect_ratio',
  'upscale_scale',
  'auto_orient',
  'rotation_fixed',
  'rotation_angle',
  'rotation_expand',
  'rotation_fill_color',
  'flip_horizontal',
  'flip_vertical',
  'deskew',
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
  'saturation_adjust',
  'vibrance',
  'color_temperature',
  'tint_adjust',
  'color_profile',
  'sharpen_amount',
  'sharpen_radius',
  'sharpen_threshold',
  'clarity',
  'denoise_method',
  'denoise_strength',
  'dehaze',
  'dehaze_strength',
  'lens_ca_removal',
  'lens_ca_strength',
  'lens_vignette_correction',
  'lens_vignette_strength',
  'lens_distortion_correction',
  'lens_distortion_k1',
  'lens_distortion_k2',
  'purple_fringe_removal',
  'purple_fringe_strength',
  'despeckle',
  'despeckle_strength',
  'dust_scratch_removal',
  'dust_scratch_radius',
  'dust_scratch_threshold',
  'moire_removal',
  'moire_strength',
  'descreen',
  'descreen_strength',
  'auto_trim',
  'auto_trim_fuzz',
  'remove_color_cast',
  'color_cast_target',
  'restore_faded',
  'restore_faded_strength',
  'binarize',
  'binarize_method',
  'binarize_block_size',
  'invert_negative',
  'watermark_text',
  'watermark_position',
  'watermark_opacity',
  'watermark_color',
  'border_width',
  'border_color',
  'aspect_ratio_pad',
  'aspect_ratio_pad_color',
  'circle_crop',
  'circle_crop_background',
  'dpi',
  'film_grain',
  'film_grain_intensity',
  'film_grain_size',
  'film_grain_color',
  'red_eye_removal',
  'deconvolution_sharpen',
  'deconvolution_sigma',
  'deconvolution_method',
  'content_dewarp',
  'content_dewarp_strength',
  'optimize_file_size',
  'optimize_target_bytes',
  'quality_validation',
  'quality_min_ssim',
  'quality_min_psnr',
] as const;

/** What an inline snapshot holds for an option the request left out. */
export const OPTION_DEFAULTS: Readonly<Record<(typeof OPTION_FIELDS)[number], unknown>> = {
  target_width: null,
  target_height: null,
  output_format: 'jpeg',
  quality: 90,
  resize_mode: 'fit',
  resampling: 'lanczos',
  crop_mode: 'none',
  crop_aspect_ratio: '',
  upscale_scale: null,
  auto_orient: false,
  rotation_fixed: '',
  rotation_angle: null,
  rotation_expand: true,
  rotation_fill_color: [],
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
  lens_ca_strength: null,
  lens_vignette_correction: false,
  lens_vignette_strength: null,
  lens_distortion_correction: false,
  lens_distortion_k1: null,
  lens_distortion_k2: null,
  purple_fringe_removal: false,
  purple_fringe_strength: null,
  despeckle: false,
  despeckle_strength: null,
  dust_scratch_removal: false,
  dust_scratch_radius: null,
  dust_scratch_threshold: null,
  moire_removal: false,
  moire_strength: null,
  descreen: false,
  descreen_strength: null,
  auto_trim: false,
  auto_trim_fuzz: null,
  remove_color_cast: false,
  color_cast_target: 'auto',
  restore_faded: false,
  restore_faded_strength: null,
  binarize: false,
  binarize_method: 'otsu',
  binarize_block_size: null,
  invert_negative: false,
  watermark_text: '',
  watermark_position: 'bottom_right',
  watermark_opacity: null,
  watermark_color: '#ffffff',
  border_width: null,
  border_color: '#000000',
  aspect_ratio_pad: '',
  aspect_ratio_pad_color: '#000000',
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
  quality_validation: false,
  quality_min_ssim: 0.65,
  quality_min_psnr: 20.0,
};

// ---- the shared validators ------------------------------------------------------------------------------------

const isDict = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Whether a value is unset: null or ''. */
const noneOrEmpty = (value: unknown): boolean => value === null || value === '';

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

/** `validate_hex_color`: "#rrggbb" or blank (the step's default). */
export function validateHexColor(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text && !HEX_COLOR.test(text)) throw invalid('Use a hex colour like #ff8800.');
  return text;
}

/** `validate_color_profile`: blank, srgb, display_p3 or adobe_rgb. */
export function validateColorProfile(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text && !(COLOUR_SPACES as readonly string[]).includes(text)) {
    throw invalid(`color_profile must be blank or one of ${COLOUR_SPACES.join(', ')}.`);
  }
  return text;
}

/** `validate_rgb_fill`: [] (black) or 3 (RGB) or 4 (RGBA) integers 0-255. */
export function validateRgbFill(value: unknown): unknown {
  if (noneOrEmpty(value)) return [];
  if (
    !Array.isArray(value) ||
    ![0, 3, 4].includes(value.length) ||
    value.some((v) => typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 255)
  ) {
    throw invalid('rotation_fill_color must be [] or 3 (RGB) or 4 (RGBA) integers 0-255.');
  }
  return value;
}

/** `validate_crop_aspect_ratio`: blank, or a ratio `parse_aspect_ratio` reads (its own message otherwise). */
export function validateCropAspectRatio(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text) {
    try {
      parseAspectRatio(text);
    } catch (error) {
      if (error instanceof StepError) throw invalid(error.message);
      throw error;
    }
  }
  return text;
}

/** Cross-field checks; `current` supplies values a PATCH leaves out. */
export function validateOptionCombinations(
  attrs: Record<string, unknown>,
  current: (name: string) => unknown = () => null,
): void {
  const value = (name: string) => (Object.hasOwn(attrs, name) ? attrs[name] : current(name));
  if (value('crop_mode') === 'aspect_ratio' && !value('crop_aspect_ratio')) {
    throw new Invalid({ crop_aspect_ratio: ["Required when crop_mode is 'aspect_ratio'."] });
  }
  if (value('optimize_file_size') && !value('optimize_target_bytes')) {
    throw new Invalid({ optimize_target_bytes: ['Required when optimize_file_size is on.'] });
  }
}

/** Whether a JSON value counts as set: empty arrays and objects do not, nor do null, false, 0 and ''. */
export function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (isDict(value)) return Object.keys(value).length > 0;
  return Boolean(value);
}

// ---- the preset's validation -----------------------------------------------------------------------------------

/** The 64-bit ranges of SQLite's integer columns, as field bounds. */
const POSITIVE: { min: Bound; max: Bound } = {
  min: bound('0'),
  max: bound('9223372036854775807'),
};
const SIGNED: { min: Bound; max: Bound } = {
  min: bound('-9223372036854775808'),
  max: bound('9223372036854775807'),
};
const range = (name: string) => {
  const [low, high] = OPTION_RANGES[name]!;
  return { min: bound(String(low)), max: bound(String(high)) };
};

type ModelKind =
  | 'bool'
  | 'float'
  | 'json'
  | ['char', number]
  | ['int', { min: Bound; max: Bound }]
  | ['choice', readonly (string | number)[]];

/** The field for each preset option. */
const PRESET_MODEL: Readonly<Record<string, { kind: ModelKind; nullable?: boolean }>> = {
  target_width: { kind: ['int', range('target_width')], nullable: true },
  target_height: { kind: ['int', range('target_height')], nullable: true },
  output_format: { kind: ['choice', OUTPUT_FORMATS] },
  quality: { kind: ['int', POSITIVE] },
  resize_mode: { kind: ['choice', RESIZE_MODES] },
  resampling: { kind: ['choice', RESAMPLINGS] },
  crop_mode: { kind: ['choice', CROP_MODES] },
  crop_aspect_ratio: { kind: ['char', 9] },
  upscale_scale: { kind: ['int', SIGNED], nullable: true },
  rotation_fixed: { kind: ['char', 5] },
  rotation_angle: { kind: 'float', nullable: true },
  rotation_fill_color: { kind: 'json' },
  tone_curve_preset: { kind: ['char', 30] },
  color_profile: { kind: ['char', 20] },
  sharpen_threshold: { kind: ['int', SIGNED], nullable: true },
  denoise_method: { kind: ['char', 20] },
  dust_scratch_radius: { kind: ['int', SIGNED], nullable: true },
  dust_scratch_threshold: { kind: ['int', SIGNED], nullable: true },
  auto_trim_fuzz: { kind: ['int', SIGNED], nullable: true },
  color_cast_target: { kind: ['char', 10] },
  binarize_method: { kind: ['char', 20] },
  binarize_block_size: { kind: ['int', SIGNED], nullable: true },
  watermark_text: { kind: ['char', 200] },
  watermark_position: { kind: ['char', 20] },
  watermark_color: { kind: ['char', 7] },
  border_width: { kind: ['int', range('border_width')], nullable: true },
  border_color: { kind: ['char', 7] },
  aspect_ratio_pad: { kind: ['char', 10] },
  aspect_ratio_pad_color: { kind: ['char', 7] },
  circle_crop_background: { kind: ['char', 7] },
  dpi: { kind: ['int', range('dpi')], nullable: true },
  deconvolution_method: { kind: ['char', 10] },
  optimize_target_bytes: {
    kind: ['int', { min: bound('1024'), max: bound('50000000') }],
    nullable: true,
  },
};

/** The preset's float options with their bounds (as the messages print them: `5.0`, not `5`). */
const PRESET_FLOAT_BOUNDS: Readonly<Record<string, { min: Bound; max: Bound }>> = {
  rotation_angle: range('rotation_angle'),
  film_grain_intensity: { min: bound('0'), max: bound('100') },
  film_grain_size: { min: bound('0.5'), max: bound('5.0') },
  deconvolution_sigma: { min: bound('0.5'), max: bound('10.0') },
  content_dewarp_strength: { min: bound('0'), max: bound('100') },
};

/** The float options (every one nullable). */
const FLOAT_OPTIONS = new Set([
  'rotation_angle',
  'brightness',
  'contrast_adjust',
  'exposure_ev',
  'gamma',
  'shadows',
  'highlights',
  'saturation_adjust',
  'vibrance',
  'color_temperature',
  'tint_adjust',
  'sharpen_amount',
  'sharpen_radius',
  'clarity',
  'denoise_strength',
  'dehaze_strength',
  'lens_ca_strength',
  'lens_vignette_strength',
  'lens_distortion_k1',
  'lens_distortion_k2',
  'purple_fringe_strength',
  'despeckle_strength',
  'moire_strength',
  'descreen_strength',
  'restore_faded_strength',
  'watermark_opacity',
  'film_grain_intensity',
  'film_grain_size',
  'deconvolution_sigma',
  'content_dewarp_strength',
  'quality_min_ssim',
  'quality_min_psnr',
]);

const PRESET_METHODS: Readonly<Record<string, (value: unknown) => unknown>> = {
  upscale_scale: (value) => {
    if (value !== null && !(UPSCALE_SCALES as readonly unknown[]).includes(value)) {
      throw invalid('upscale_scale must be 2, 3 or 4.');
    }
    return value;
  },
  deconvolution_method: (value) => {
    if (!(DECONVOLUTION_METHODS as readonly unknown[]).includes(value)) {
      throw invalid("deconvolution_method must be 'wiener' or 'rl'.");
    }
    return value;
  },
  crop_aspect_ratio: validateCropAspectRatio,
  rotation_fill_color: validateRgbFill,
  aspect_ratio_pad_color: validateHexColor,
  circle_crop_background: validateHexColor,
  border_color: validateHexColor,
  watermark_color: validateHexColor,
  color_profile: validateColorProfile,
  quality: (value) => {
    if ((value as number) < 1 || (value as number) > 100) {
      throw invalid('Quality must be between 1 and 100.');
    }
    return value;
  },
};

function presetSpec(name: string): FieldSpec {
  let kind: FieldKind;
  let allowNull = false;
  if (FLOAT_OPTIONS.has(name)) {
    kind = { type: 'float', ...PRESET_FLOAT_BOUNDS[name] };
    allowNull = true;
  } else if (name in PRESET_MODEL) {
    const model = PRESET_MODEL[name]!;
    allowNull = model.nullable ?? false;
    const k = model.kind;
    if (k === 'json') kind = { type: 'json' };
    else if (k === 'bool' || k === 'float') kind = { type: k };
    else if (k[0] === 'char') kind = { type: 'char', max: k[1], blank: true };
    else if (k[0] === 'int') kind = { type: 'int', ...k[1] };
    else kind = { type: 'choice', choices: k[1] };
  } else {
    kind = { type: 'bool' };
  }
  return { name, kind, allowNull, method: PRESET_METHODS[name] };
}

// ---- the new job's validation (declared fields) ----------------------------------------------------------------

const opt = (name: string, kind: FieldKind, extra: Partial<FieldSpec> = {}): FieldSpec => ({
  name,
  kind,
  ...extra,
});
const def = (value: unknown) => () => structuredClone(value);
const boolDefault = (name: string, value = false) =>
  opt(name, { type: 'bool' }, { default: def(value) });
const floatNull = (name: string, bounds: Partial<{ min: Bound; max: Bound }> = {}) =>
  opt(name, { type: 'float', ...bounds }, { allowNull: true, default: def(null) });
const intNull = (name: string, bounds: Partial<{ min: Bound; max: Bound }> = {}) =>
  opt(name, { type: 'int', ...bounds }, { allowNull: true, default: def(null) });
const charDefault = (name: string, value: string, extra: Partial<FieldSpec> = {}) =>
  opt(name, { type: 'char', blank: true }, { default: def(value), ...extra });
const charMax = (name: string, max: number, value: string, extra: Partial<FieldSpec> = {}) =>
  opt(name, { type: 'char', blank: true, max }, { default: def(value), ...extra });
/** A field validator: what it returns is ignored. */
const check = (fn: (value: unknown) => unknown) => [fn];

/** The fields that are not options: they come first, and their methods read the database. */
interface JobState {
  preset: PresetRow | null;
}

function jobFields(
  db: Db,
  orgId: number,
  state: JobState,
  more: readonly OptionField[],
): FieldSpec[] {
  return [
    opt(
      'preset_id',
      { type: 'uuid' },
      {
        allowNull: true,
        default: def(null),
        method: async (value) => {
          state.preset = null;
          if (value === null) return null;
          const preset = await db
            .selectFrom('processing_processingpreset')
            .selectAll()
            .where('id', '=', value as string)
            .executeTakeFirst();
          // System presets are available to all; custom presets must belong to the organization
          if (!preset || (!preset.is_system && preset.organization_id !== orgId)) {
            throw invalid('Preset not found.');
          }
          state.preset = preset;
          return value;
        },
      },
    ),
    opt(
      'image_ids',
      { type: 'uuidList' },
      {
        default: def([]),
        method: async (value) => {
          const ids = value as string[];
          if (!ids.length) return ids;
          const requested = [...new Set(ids)];
          // Ids from another organization are "not found", as missing ones are; deleted images still count
          const counts = await inChunks(requested, (chunk) =>
            db
              .selectFrom('images_image')
              .select((eb) => eb.fn.countAll<number>().as('n'))
              .where('id', 'in', chunk)
              .where('organization_id', '=', orgId)
              .execute(),
          );
          const n = counts.reduce((sum, row) => sum + Number(row.n), 0);
          if (n !== requested.length) throw invalid('One or more images not found.');
          return ids;
        },
      },
    ),
    opt(
      'batch_id',
      { type: 'uuid' },
      {
        allowNull: true,
        default: def(null),
        method: async (value) => {
          if (value === null) return null;
          const batch = await db
            .selectFrom('batches_batch')
            .select('id')
            .where('id', '=', value as string)
            .where('organization_id', '=', orgId)
            .executeTakeFirst();
          if (!batch) throw invalid('Batch not found.');
          return value;
        },
      },
    ),
    opt('output_format', { type: 'choice', choices: OUTPUT_FORMATS }),
    opt('quality', { type: 'int', min: bound('1'), max: bound('100') }),
    opt('target_width', { type: 'int', ...range('target_width') }, { allowNull: true }),
    opt('target_height', { type: 'int', ...range('target_height') }, { allowNull: true }),
    opt('resize_mode', { type: 'choice', choices: RESIZE_MODES }),
    opt('resampling', { type: 'choice', choices: RESAMPLINGS }),
    opt('crop_mode', { type: 'choice', choices: CROP_MODES }, { allowNull: true }),
    charMax('crop_aspect_ratio', 9, '', { method: validateCropAspectRatio }),
    opt(
      'upscale_scale',
      { type: 'choice', choices: UPSCALE_SCALES },
      { allowNull: true, default: def(null) },
    ),
    boolDefault('auto_orient'),
    charDefault('rotation_fixed', ''),
    floatNull('rotation_angle', range('rotation_angle')),
    boolDefault('rotation_expand', true),
    opt(
      'rotation_fill_color',
      { type: 'json' },
      { default: def([]), validators: check(validateRgbFill) },
    ),
    boolDefault('flip_horizontal'),
    boolDefault('flip_vertical'),
    boolDefault('deskew'),
    floatNull('brightness'),
    floatNull('contrast_adjust'),
    floatNull('exposure_ev'),
    floatNull('gamma'),
    floatNull('shadows'),
    floatNull('highlights'),
    boolDefault('auto_levels'),
    boolDefault('auto_contrast'),
    boolDefault('auto_white_balance'),
    boolDefault('histogram_equalization'),
    charDefault('tone_curve_preset', ''),
    floatNull('saturation_adjust'),
    floatNull('vibrance'),
    floatNull('color_temperature'),
    floatNull('tint_adjust'),
    charDefault('color_profile', '', { validators: check(validateColorProfile) }),
    floatNull('sharpen_amount'),
    floatNull('sharpen_radius'),
    intNull('sharpen_threshold'),
    floatNull('clarity'),
    charDefault('denoise_method', ''),
    floatNull('denoise_strength'),
    boolDefault('dehaze'),
    floatNull('dehaze_strength'),
    boolDefault('lens_ca_removal'),
    floatNull('lens_ca_strength'),
    boolDefault('lens_vignette_correction'),
    floatNull('lens_vignette_strength'),
    boolDefault('lens_distortion_correction'),
    floatNull('lens_distortion_k1'),
    floatNull('lens_distortion_k2'),
    boolDefault('purple_fringe_removal'),
    floatNull('purple_fringe_strength'),
    boolDefault('despeckle'),
    floatNull('despeckle_strength'),
    boolDefault('dust_scratch_removal'),
    intNull('dust_scratch_radius'),
    intNull('dust_scratch_threshold'),
    boolDefault('moire_removal'),
    floatNull('moire_strength'),
    boolDefault('descreen'),
    floatNull('descreen_strength'),
    boolDefault('auto_trim'),
    intNull('auto_trim_fuzz'),
    boolDefault('remove_color_cast'),
    charDefault('color_cast_target', 'auto'),
    boolDefault('restore_faded'),
    floatNull('restore_faded_strength'),
    boolDefault('binarize'),
    charDefault('binarize_method', 'otsu'),
    intNull('binarize_block_size'),
    boolDefault('invert_negative'),
    charDefault('watermark_text', ''),
    charDefault('watermark_position', 'bottom_right'),
    floatNull('watermark_opacity'),
    charDefault('watermark_color', '#ffffff', { validators: check(validateHexColor) }),
    intNull('border_width', range('border_width')),
    charDefault('border_color', '#000000', { validators: check(validateHexColor) }),
    charDefault('aspect_ratio_pad', ''),
    charMax('aspect_ratio_pad_color', 7, '#000000', { validators: check(validateHexColor) }),
    boolDefault('circle_crop'),
    charMax('circle_crop_background', 7, '', { validators: check(validateHexColor) }),
    intNull('dpi', range('dpi')),
    boolDefault('film_grain'),
    floatNull('film_grain_intensity', { min: bound('0'), max: bound('100') }),
    floatNull('film_grain_size', { min: bound('0.5'), max: bound('5') }),
    boolDefault('film_grain_color', true),
    boolDefault('red_eye_removal'),
    boolDefault('deconvolution_sharpen'),
    floatNull('deconvolution_sigma', { min: bound('0.5'), max: bound('10') }),
    opt(
      'deconvolution_method',
      { type: 'choice', choices: DECONVOLUTION_METHODS },
      { default: def('wiener') },
    ),
    boolDefault('content_dewarp'),
    floatNull('content_dewarp_strength', { min: bound('0'), max: bound('100') }),
    boolDefault('optimize_file_size'),
    intNull('optimize_target_bytes', { min: bound('1024'), max: bound('50000000') }),
    boolDefault('quality_validation'),
    floatNull('quality_min_ssim'),
    floatNull('quality_min_psnr'),
    ...more.map(({ name, job }) => ({ name, ...job })),
  ];
}

/** A validated new job: the job row's inputs. */
export interface JobCreate {
  presetId: string | null;
  batchId: string | null;
  /** The snapshot exactly as it is frozen (`image_ids` included when given). */
  snapshot: Record<string, unknown>;
}

/** The request body as validation sees it: an object, or the non-field error. */
function objectBody(body: unknown): Record<string, unknown> {
  const input = parse(z.unknown(), body);
  if (input === null) throw new FieldErrors({ non_field_errors: ['This field may not be null.'] });
  if (!isDict(input)) {
    throw new FieldErrors({
      non_field_errors: [`Invalid data. Expected a dictionary, but got ${jsonTypeName(input)}.`],
    });
  }
  return input;
}

const nonField = (message: string) => new FieldErrors({ non_field_errors: [message] });

/** A module's refusal of a preset that a file brings, by the code it is skipped under. */
export class PresetRefused extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'PresetRefused';
  }
}

/** Every option: the engine's own and the modules'. Every rule about a preset or a new job is here. */
export interface OptionRules {
  /** Every option a job freezes, in the snapshot's order. */
  readonly names: readonly string[];
  /** A preset's writable fields, in response order. */
  readonly presetFields: readonly FieldSpec[];
  /** The new job's fields (the option fields after the three ids); for tests that compare its rules with the preset's. */
  readonly jobFields: readonly FieldSpec[];
  /** A preset's option as the API shows it. */
  value(row: PresetRow, name: string): unknown;
  /** Validated options (and the name) as column values. */
  columns(data: Record<string, unknown>): Record<string, unknown>;
  /** The names a preset in the list shows beside the engine's own. */
  readonly listed: readonly string[];
  /**
   * Validates a preset for a create (`instance` null), a PUT or a PATCH (`partial`), or one a file brings (`imported`): the
   * field errors (400), then the option combinations (400), then the modules' own checks (`PresetRefused` for an imported
   * one). Returns the validated data (the fields the request gave, cleaned).
   */
  validatePreset(
    body: unknown,
    options?: { instance?: PresetRow | null; partial?: boolean; imported?: boolean },
  ): Promise<Record<string, unknown>>;
  /**
   * Validates a new job: field errors (`FieldErrors`, in field order), every id checked against the organization, then the
   * modules' own checks. Ids are the database form (32 hex).
   */
  validateJobCreate(db: Db, org: ActiveOrg, body: unknown): Promise<JobCreate>;
  /** The snapshot of a job made from a preset. */
  snapshotFromPreset(preset: PresetRow): Record<string, unknown>;
  /** The snapshot of an inline job: every option, the request's value or the field's default. */
  snapshotFromInline(data: Record<string, unknown>): Record<string, unknown>;
}

export function createOptionRules(parts: readonly OptionPart[] = []): OptionRules {
  const more = parts.flatMap((part) => part.fields);
  const names: readonly string[] = [...OPTION_FIELDS, ...more.map((field) => field.name)];
  if (new Set(names).size !== names.length) throw new Error('an option is named twice');
  const defaults: Readonly<Record<string, unknown>> = {
    ...OPTION_DEFAULTS,
    ...Object.fromEntries(more.map((field) => [field.name, field.default])),
  };
  const { value, columnValue } = presetReader(more);
  const presetFields: readonly FieldSpec[] = [
    { name: 'name', kind: { type: 'char', max: 255 }, required: true },
    ...OPTION_FIELDS.map(presetSpec),
    ...more.map(({ name, preset }) => ({ name, ...preset })),
  ];
  const check = (values: OptionValues, before?: OptionValues, imported = false) => {
    for (const part of parts) {
      try {
        part.check?.(values, before);
      } catch (error) {
        if (imported && error instanceof HttpError)
          throw new PresetRefused(part.importCode ?? 'invalid_preset');
        throw error;
      }
    }
  };

  const valuesOf = (preset: PresetRow) =>
    Object.fromEntries(names.map((name) => [name, value(preset, name)]));
  const snapshotFromPreset = (preset: PresetRow): Record<string, unknown> => ({
    preset_id: uuidOut(preset.id),
    preset_name: preset.name,
    ...valuesOf(preset),
  });
  const snapshotFromInline = (data: Record<string, unknown>) => {
    const snapshot: Record<string, unknown> = { preset_id: null, preset_name: 'Custom (inline)' };
    for (const name of names)
      snapshot[name] = Object.hasOwn(data, name) ? data[name] : structuredClone(defaults[name]);
    return snapshot;
  };

  return {
    names,
    presetFields,
    jobFields: jobFields(null as unknown as Db, 0, { preset: null }, more),
    value,
    columns: (data) =>
      Object.fromEntries(Object.entries(data).map(([k, v]) => [k, columnValue(k, v)])),
    listed: more.filter((field) => field.listed).map((field) => field.name),
    snapshotFromPreset,
    snapshotFromInline,

    async validatePreset(body, options = {}) {
      const input = objectBody(body);
      const { data, errors } = await runFields(presetFields, input, options.partial ?? false);
      if (Object.keys(errors).length) throw new FieldErrors(errors);
      const instance = options.instance ?? null;
      const stored = (name: string) => (instance ? value(instance, name) : null);
      try {
        validateOptionCombinations(data, stored);
      } catch (error) {
        if (error instanceof Invalid)
          throw new FieldErrors(error.messages as Record<string, unknown>);
        throw error;
      }
      check(data, instance ? valuesOf(instance) : undefined, options.imported);
      return data;
    },

    async validateJobCreate(db, org, body) {
      const input = objectBody(body);
      const state: JobState = { preset: null };
      const { data, errors } = await runFields(jobFields(db, org.id, state, more), input);
      if (Object.keys(errors).length) throw new FieldErrors(errors);

      const imageIds = data.image_ids as string[];
      const batchId = data.batch_id as string | null;
      if (!imageIds.length && !batchId) {
        throw nonField("Either 'image_ids' or 'batch_id' must be provided.");
      }
      if (imageIds.length && batchId) {
        throw nonField("Provide either 'image_ids' or 'batch_id', not both.");
      }
      const preset = state.preset;
      const snapshot = preset ? snapshotFromPreset(preset) : snapshotFromInline(data);
      check(snapshot);

      if (!data.preset_id) {
        if (!Object.hasOwn(data, 'output_format') || !Object.hasOwn(data, 'quality')) {
          throw nonField(
            "When 'preset_id' is not provided, 'output_format' and 'quality' are required.",
          );
        }
        try {
          validateOptionCombinations(data);
        } catch (error) {
          if (error instanceof Invalid)
            throw new FieldErrors(error.messages as Record<string, unknown>);
          throw error;
        }
      }

      if (imageIds.length) snapshot.image_ids = imageIds.map(uuidOut);
      return { presetId: preset?.id ?? null, batchId, snapshot };
    },
  };
}

/** A refusal the route turns into a 404 or 403 (kept here so the routes share one wording). */
export const SYSTEM_READ_ONLY = 'System presets are read-only.';
export const SYSTEM_NOT_DELETABLE = 'System presets cannot be deleted.';
export const NO_PRESET = 'No ProcessingPreset matches the given query.';
