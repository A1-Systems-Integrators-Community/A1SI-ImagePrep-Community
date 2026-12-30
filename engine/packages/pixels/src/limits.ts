// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Size limits and the pre-admission estimate: the check that runs after the
// header probe and before any decode (it works the same on all three OSes).
import { ImageSafetyError, StepError, opt, type Options, type PipelinePlan } from './types.js';
import { parseAspectRatio, parsePadRatio, roundHalfEven } from './util.js';

export interface PixelLimits {
  maxPixels: number;
  maxDimension: number;
  maxFileBytes: number;
}

/** The settings' defaults (`IMAGE_MAX_PIXELS`, `IMAGE_MAX_DIMENSION`, `IMAGE_MAX_FILE_SIZE`). */
export const DEFAULT_LIMITS: Readonly<PixelLimits> = {
  maxPixels: 50_000_000,
  maxDimension: 10_000,
  maxFileBytes: 50 * 1024 * 1024,
};

let current: PixelLimits = { ...DEFAULT_LIMITS };

export function setLimits(limits: Partial<PixelLimits>): void {
  current = { ...current, ...limits };
}
export function getLimits(): Readonly<PixelLimits> {
  return current;
}

const group = (n: number) => n.toLocaleString('en-US');

/** `validate_image_dimensions`: a refusal carries the contract's message and code. */
export function validateImageDimensions(width: number, height: number): void {
  const { maxDimension, maxPixels } = current;
  // Written so that NaN, Infinity and non-numbers fail: every comparison with NaN is false
  if (!(Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0)) {
    throw new ImageSafetyError('Image dimensions must be positive.', 'invalid_dimensions');
  }
  if (!(width <= maxDimension && height <= maxDimension)) {
    throw new ImageSafetyError(
      `Image dimensions ${width}x${height} exceed the maximum allowed dimension of ${maxDimension}px.`,
      'dimension_too_large',
    );
  }
  if (!(width * height <= maxPixels)) {
    throw new ImageSafetyError(
      `Image has ${group(width * height)} pixels (${width}x${height}), which exceeds the maximum of ${group(maxPixels)} pixels.`,
      'too_many_pixels',
    );
  }
}

/** `validate_file_size`. */
export function validateFileSize(size: number, max: number = current.maxFileBytes): void {
  if (!(size <= max)) {
    throw new ImageSafetyError(
      `File size ${(size / 1048576).toFixed(1)}MB exceeds the maximum allowed size of ${(max / 1048576).toFixed(0)}MB.`,
      'file_too_large',
    );
  }
}

/** `check_output_size`: refuse a result beyond the upload limits, before allocating it. */
export function checkOutputSize(width: number, height: number, what: string): void {
  try {
    validateImageDimensions(width, height);
  } catch (error) {
    if (error instanceof ImageSafetyError)
      throw new StepError(`${what} is refused: ${error.message}`);
    throw error;
  }
}

/** The canvas size of a `width` x `height` image rotated by `angle` degrees with `expand`. */
export function rotatedSize(width: number, height: number, angle: number): [number, number] {
  const rad = (angle * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  // Round first: cos(90 degrees) is 6e-17, not 0, and would push an exact size up by a pixel.
  const round6 = (v: number) => Math.round(v * 1e6) / 1e6;
  return [
    Math.ceil(round6(width * cos + height * sin)),
    Math.ceil(round6(width * sin + height * cos)),
  ];
}

// ---- The estimate ---------------------------------------------------------------------------------------------

/** Bytes per pixel a step holds at its peak, on top of the image itself (measured: step-memory notes, 24 to 50 MP). */
const STEP_BYTES_PER_PIXEL: Record<string, number> = {
  geometry: 8, // input and output raster, 4 B/px each at worst
  canvas: 8,
  tone: 8,
  colour: 12, // a float LAB or HSV plane is 4 B/px each
  effect: 16, // sharpen, clarity, film grain, denoise, lens, scan: under 16 B/px (cv at 12 MP: at most 14.5)
  restoration: 40, // wavelet and TV denoise, moire removal: float32 planes per channel (cv, macOS: 17.8 to 31 B/px at 50 MP)
  encode: 6, // the encoder's input view plus its output
  avif: 36, // libheif and aom: about 1.6 GiB over a 50 MP RGBA raster (macOS)
};

export interface Estimate {
  /** The size the image has after the planned steps that change it. */
  width: number;
  height: number;
  /** The most memory any stage holds, in bytes. */
  peakBytes: number;
  bytesPerPixel: number;
}

const GROUPS: Array<[keyof typeof STEP_BYTES_PER_PIXEL, string[]]> = [
  [
    'effect',
    [
      'sharpen_amount',
      'clarity',
      'denoise_method',
      'dehaze',
      'despeckle',
      'dust_scratch_removal',
      'moire_removal',
      'descreen',
      'film_grain',
      'red_eye_removal',
      'deconvolution_sharpen',
      'content_dewarp',
      'lens_ca_removal',
      'lens_vignette_correction',
      'lens_distortion_correction',
      'purple_fringe_removal',
      'restore_faded',
      'binarize',
      'invert_negative',
      'remove_color_cast',
      'auto_trim',
      'deskew',
    ],
  ],
  ['colour', ['shadows', 'highlights', 'tone_curve_preset', 'vibrance', 'histogram_equalization']],
];

function on(config: Options, key: string): boolean {
  const v = config[key];
  return v !== null && v !== undefined && v !== false && v !== 0 && v !== '';
}

/** The size after resize, upscale and canvas steps, from the options alone (no pixels): the same rules as the steps. */
export function plannedSize(width: number, height: number, config: Options): [number, number] {
  let w = width;
  let h = height;
  // A number option, 0 when unset; anything that is not a finite number poisons the plan (NaN), which `admit` refuses
  const n = (key: string): number => {
    const v = config[key];
    if (v === null || v === undefined || v === '') return 0;
    const x = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
    return Number.isFinite(x) ? x : NaN;
  };
  // the steps' own parsers: the crop's `parse_aspect_ratio` (a bad ratio fails the crop step, so there is no crop to
  // plan) and the pad's `int()` on each side (a bad ratio leaves the image as it is)
  const cropRatio = (value: unknown): [number, number] | null => {
    try {
      return parseAspectRatio(value);
    } catch {
      return null;
    }
  };
  const fixed = n('rotation_fixed');
  if (fixed === 90 || fixed === 270) [w, h] = [h, w];
  const angle = n('rotation_angle');
  if (Number.isNaN(angle)) return [NaN, NaN];
  if (angle !== 0 && opt(config, 'rotation_expand', true)) [w, h] = rotatedSize(w, h, angle);
  // the aspect-ratio crop comes before the resize
  const crop =
    config['crop_mode'] === 'aspect_ratio' && config['crop_aspect_ratio']
      ? cropRatio(config['crop_aspect_ratio'])
      : null;
  if (crop) {
    const target = crop[0] / crop[1];
    if (w / h > target) w = Math.min(w, Math.max(1, roundHalfEven(h * target)));
    else h = Math.min(h, Math.max(1, roundHalfEven(w / target)));
  }
  const tw = n('target_width');
  const th = n('target_height');
  if (Number.isNaN(tw) || Number.isNaN(th)) return [NaN, NaN];
  if (tw || th) {
    const mode = String(opt(config, 'resize_mode', 'fit'));
    if (mode === 'percent') {
      if (tw) {
        w = Math.max(1, roundHalfEven((w * tw) / 100));
        h = Math.max(1, roundHalfEven((h * tw) / 100));
      }
    } else if (mode === 'fill' || mode === 'exact') {
      const nw = tw || Math.max(1, roundHalfEven(w * (th / h)));
      const nh = th || Math.max(1, roundHalfEven(h * (tw / w)));
      [w, h] = [nw, nh];
    } else {
      const oneSide = !tw || !th;
      const bw = tw || Math.max(1, roundHalfEven(w * (th / h)));
      const bh = th || Math.max(1, roundHalfEven(h * (tw / w)));
      let nw = bw;
      let nh = bh;
      if (!oneSide) {
        const k = Math.min(bw / w, bh / h);
        nw = Math.max(1, roundHalfEven(w * k));
        nh = Math.max(1, roundHalfEven(h * k));
      }
      if (!(mode === 'fit_down' && nw >= w && nh >= h)) [w, h] = [nw, nh];
    }
  }
  const scale = n('upscale_scale');
  if (scale === 2 || scale === 3 || scale === 4) [w, h] = [w * scale, h * scale];
  if (config['circle_crop']) w = h = Math.min(w, h);
  const border = n('border_width');
  if (Number.isNaN(border)) return [NaN, NaN];
  if (border > 0) [w, h] = [w + 2 * border, h + 2 * border];
  let target: number | null;
  try {
    target = config['aspect_ratio_pad'] ? parsePadRatio(config['aspect_ratio_pad']) : null;
  } catch {
    target = null; // the division overflows: the pad step fails, so there is no pad to plan
  }
  if (target !== null && target > 0) {
    if (Math.abs(w / h - target) >= 0.01) {
      if (w / h > target) h = Math.trunc(w / target);
      else w = Math.trunc(h * target);
    }
  }
  return [w, h];
}

/**
 * Estimate the peak memory of a job from the header's size and the options, before decoding. Refuses (as
 * `ImageSafetyError`) a final size past the upload limits, which the steps would refuse later at more cost.
 */
export function estimateJob(
  width: number,
  height: number,
  config: Options,
  plans: readonly PipelinePlan[] = [],
): Estimate {
  const [fw, fh] = plannedSize(width, height, config);
  let bpp = Math.max(STEP_BYTES_PER_PIXEL.geometry!, STEP_BYTES_PER_PIXEL.encode!);
  for (const [name, keys] of GROUPS) {
    if (keys.some((k) => on(config, k))) bpp = Math.max(bpp, STEP_BYTES_PER_PIXEL[name]!);
  }
  if (on(config, 'moire_removal') || ['wavelet', 'tv'].includes(String(config['denoise_method']))) {
    bpp = Math.max(bpp, STEP_BYTES_PER_PIXEL.restoration!);
  }
  if (String(config['output_format']).toLowerCase() === 'avif') {
    bpp = Math.max(bpp, STEP_BYTES_PER_PIXEL.avif!);
  }
  for (const plan of plans) bpp = Math.max(bpp, plan.bytesPerPixel?.(config) ?? 0);
  const decodePeak = width * height * 8; // the decoded raster plus the decoder's own buffer
  const stagePeak = Math.max(width * height, fw * fh) * (bpp + 4);
  return { width: fw, height: fh, peakBytes: Math.max(decodePeak, stagePeak), bytesPerPixel: bpp };
}

/**
 * The admission check: dimensions, then the planned final size, then the memory budget, which the caller must give
 * (the worker's memory cap, in bytes): a missing, zero, negative or non-finite budget is a TypeError, never "no limit".
 */
export function admit(
  width: number,
  height: number,
  config: Options,
  memoryBytes: number,
  plans: readonly PipelinePlan[] = [],
): Estimate {
  // The budget is the caller's (the worker's memory cap): without one there is nothing to admit against
  if (!(typeof memoryBytes === 'number' && Number.isFinite(memoryBytes) && memoryBytes > 0)) {
    throw new TypeError('admit needs the worker memory budget in bytes (a positive number)');
  }
  try {
    validateImageDimensions(width, height);
  } catch (error) {
    if (error instanceof ImageSafetyError) {
      throw new ImageSafetyError(
        `The source image is refused before decoding: ${error.message}`,
        'refused_before_decoding',
      );
    }
    throw error;
  }
  const estimate = estimateJob(width, height, config, plans);
  // A non-numeric option (a rotation of "abc") makes the plan NaN: refuse it rather than skip the checks
  if (![estimate.width, estimate.height, estimate.peakBytes].every(Number.isFinite)) {
    throw new ImageSafetyError('The job options give no usable image size.', 'invalid_options');
  }
  checkOutputSize(
    estimate.width,
    estimate.height,
    `Processing to ${estimate.width}x${estimate.height}`,
  );
  if (estimate.peakBytes > memoryBytes) {
    throw new ImageSafetyError(
      `This job needs about ${Math.ceil(estimate.peakBytes / 1048576)} MiB for a ${width}x${height} image, past the ${Math.floor(memoryBytes / 1048576)} MiB a worker may use.`,
      'memory_estimate',
    );
  }
  return estimate;
}
