// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `compose_pipeline`: the ordered list of steps an options snapshot asks for. The order is fixed
// here and options only switch steps on or off: orientation, aspect-ratio crop, resize, upscale, canvas, tone,
// colour, noise and sharpening, lens, scan fixes, watermark, effects, the modules' steps, DPI and quality
// validation, and format conversion LAST. The steps other packages own (denoise, lens, scan, deskew, dehaze, quality
// validation) are named here and
// run through `registerStep` (registry.ts); a step nobody registered fails the image with a clear message (`upscale`
// alone falls back to Lanczos).
import type {
  Encoded,
  Options,
  PipelineContext,
  PipelinePlan,
  PipelineStep,
  Raster,
  SpaceName,
  StepParams,
} from './types.js';
import { StepError, opt } from './types.js';
import { joinAlpha, splitAlpha } from './raster.js';
import {
  autoContrast,
  autoLevels,
  autoWhiteBalance,
  brightness,
  clarity,
  colorTemperature,
  contrast,
  exposure,
  gammaCorrection,
  histogramEqualization,
  saturation,
  shadowsHighlights,
  tint,
  toneCurve,
  unsharpMask,
  vibrance,
} from './adjust.js';
import { addBorder, aspectRatioPad, circleCrop } from './canvas.js';
import { filmGrain, removeRedEye } from './compositing.js';
import { fromSrgb, jobColourSpace, profileBytes } from './colour.js';
import {
  SIZE_TARGET_FORMATS,
  convertFormat,
  encodeToTargetSize,
  insertIccIntoJpeg,
} from './format.js';
import {
  applyExifOrientation,
  flipHorizontal,
  flipVertical,
  rotateArbitrary,
  rotateFixed,
} from './orientation.js';
import { cropToAspectRatio, resize } from './resize.js';
import { getStep, runExternal } from './registry.js';
import { upscaleResample, checkUpscaleLimits } from './upscale.js';
import { hexToRgb } from './util.js';
import { textWatermark } from './watermark.js';

/** What one step did, for the `ProcessingHistory` row. */
export interface HistoryEntry {
  operation: string;
  category: string;
  parameters: StepParams;
  durationMs: number;
}

export interface PipelineResult {
  raster: Raster;
  /** The format step's output. */
  encoded: Encoded | null;
  history: HistoryEntry[];
}

type PixelFn = (raster: Raster, ctx: PipelineContext) => Promise<Raster> | Raster;

const own = (name: string, category: string, fn: PixelFn): PipelineStep => ({
  name,
  category,
  run: async (raster, ctx) => fn(raster, ctx),
});

/** A step another package owns: `params` is what its body is handed. */
export const externalStep = (
  name: string,
  category: string,
  params: Record<string, unknown> = {},
): PipelineStep => ({
  name,
  category,
  run: (raster, ctx) => runExternal(name, raster, ctx, params),
});

/** Steps that keep an alpha channel themselves (`_HANDLES_ALPHA`); every other one runs on RGB with the alpha set aside. */
export const HANDLES_ALPHA: ReadonlySet<string> = new Set([
  'auto_orient',
  'rotate_fixed',
  'rotate_arbitrary',
  'flip_horizontal',
  'flip_vertical',
  'deskew',
  'crop',
  'face_aware_crop',
  'resize',
  'upscale',
  'circle_crop',
  'border',
  'aspect_ratio_pad',
  'auto_trim',
  'lens_distortion_correction',
  'text_watermark',
  'background_removal',
  'background_replacement',
  'film_grain',
  'red_eye_removal',
  'deconvolution_sharpen',
  'content_dewarp',
  'set_dpi',
  'quality_validation',
  'format_conversion',
]);

/** Wrap a colour-only step so an RGBA image keeps its alpha: run it on RGB, then put the alpha back. */
export function withAlphaSetAside(step: PipelineStep): PipelineStep {
  return {
    name: step.name,
    category: step.category,
    async run(raster, ctx) {
      if (raster.channels !== 4) return step.run(raster, ctx);
      const { rgb, alpha } = splitAlpha(raster);
      const out = await step.run(rgb, ctx);
      if ('bytes' in out) return out;
      if (out.width !== raster.width || out.height !== raster.height) {
        throw new StepError(
          `Step ${step.name} changed the image size, so it must handle the alpha channel itself.`,
        );
      }
      return joinAlpha(out.channels === 3 ? out : splitAlpha(out).rgb, alpha);
    },
  };
}

const bool = (config: Options, key: string): boolean => Boolean(config[key]);
const num = (config: Options, key: string): number | null => {
  const v = config[key];
  return v === null || v === undefined || v === '' ? null : Number(v);
};

/** Build the ordered steps for an options snapshot (the `ProcessingPreset` field names; unknown keys are ignored);
 *  `plans` are the modules'. */
export function composePipeline(
  config: Options,
  plans: readonly PipelinePlan[] = [],
): PipelineStep[] {
  const steps: PipelineStep[] = [];
  const space: SpaceName = jobColourSpace(config);
  const srgbColour = (hex: unknown) => fromSrgb(hexToRgb(hex), space)!;

  // 1. Orientation
  if (bool(config, 'auto_orient')) {
    steps.push(
      own('auto_orient', 'orientation', (r, ctx) => {
        // In a job the task has turned the source upright already; on its own the step turns by `sourceOrientation`
        return ctx.sourceUpright ? r : applyOrientation(r, ctx);
      }),
    );
  }
  const fixed = config['rotation_fixed'];
  if (fixed) steps.push(own('rotate_fixed', 'orientation', (r) => rotateFixed(r, Number(fixed))));
  const angle = num(config, 'rotation_angle');
  if (angle !== null && angle !== 0) {
    const fill = config['rotation_fill_color'] as number[] | null | undefined;
    const filled = fill && fill.length ? fromSrgb(fill, space) : null;
    const expand = opt(config, 'rotation_expand', true);
    steps.push(
      own('rotate_arbitrary', 'orientation', (r, ctx) =>
        rotateArbitrary(r, angle, expand, filled, ctx.signal),
      ),
    );
  }
  if (bool(config, 'flip_horizontal'))
    steps.push(own('flip_horizontal', 'orientation', (r) => flipHorizontal(r)));
  if (bool(config, 'flip_vertical'))
    steps.push(own('flip_vertical', 'orientation', (r) => flipVertical(r)));
  if (bool(config, 'deskew')) steps.push(externalStep('deskew', 'orientation'));

  // 2. Crop
  const cropMode = config['crop_mode'];
  if (cropMode === 'face_aware') {
    steps.push(
      externalStep('face_aware_crop', 'resize', {
        targetWidth: config['target_width'] || 400,
        targetHeight: config['target_height'] || 400,
      }),
    );
  } else if (cropMode === 'aspect_ratio' && config['crop_aspect_ratio']) {
    const ratio = String(config['crop_aspect_ratio']);
    steps.push(own('crop', 'resize', (r) => cropToAspectRatio(r, ratio)));
  }

  // 3. Resize, then super-resolution
  const targetWidth = num(config, 'target_width');
  const targetHeight = num(config, 'target_height');
  if (targetWidth || targetHeight) {
    const mode = opt(config, 'resize_mode', 'fit');
    const resampling = opt(config, 'resampling', 'lanczos');
    steps.push(
      own('resize', 'resize', async (r, ctx) => {
        const res = await resize(r, { width: targetWidth, height: targetHeight, mode, resampling });
        // Not enlarged: the history says why "Responsive 1920w" made a 900 px file
        if (res.kept) ctx.stepParams = { enlarged: false, kept: res.kept };
        return res.raster;
      }),
    );
  }
  const scale = num(config, 'upscale_scale');
  if (scale === 2 || scale === 3 || scale === 4) {
    steps.push(
      own('upscale', 'resize', async (r, ctx) => {
        // The model's time budget counts from the task's start (ctx.taskStartedMs); the owner reads it
        if (getStep('upscale')) {
          checkUpscaleLimits(r.width, r.height, scale);
          const out = await runExternal('upscale', r, ctx, { scale });
          ctx.stepParams = { scale, ...ctx.stepParams };
          return out;
        }
        const out = await upscaleResample(r, scale);
        ctx.stepParams = { scale, backend: 'lanczos', reason: 'model unavailable' };
        return out;
      }),
    );
  }

  // 4. Canvas
  if (bool(config, 'circle_crop')) {
    const flatten = ['jpeg', 'jpg'].includes(
      String(opt(config, 'output_format', 'jpeg')).toLowerCase(),
    );
    const background = opt(config, 'circle_crop_background', '') || '#ffffff';
    const colour = flatten ? srgbColour(background) : null;
    steps.push(own('circle_crop', 'canvas', (r) => circleCrop(r, colour)));
  }
  const borderWidth = num(config, 'border_width');
  if (borderWidth && borderWidth > 0) {
    const colour = srgbColour(opt(config, 'border_color', '#000000'));
    steps.push(own('border', 'canvas', (r) => addBorder(r, borderWidth, colour)));
  }
  const pad = config['aspect_ratio_pad'];
  if (pad) {
    const colour = srgbColour(config['aspect_ratio_pad_color'] || '#000000');
    steps.push(own('aspect_ratio_pad', 'canvas', (r) => aspectRatioPad(r, String(pad), colour)));
  }

  // 5. Tone
  if (bool(config, 'auto_levels'))
    steps.push(own('auto_levels', 'adjustments', (r) => autoLevels(r)));
  if (bool(config, 'auto_contrast'))
    steps.push(own('auto_contrast', 'adjustments', (r) => autoContrast(r)));
  if (bool(config, 'auto_white_balance'))
    steps.push(own('auto_white_balance', 'adjustments', (r) => autoWhiteBalance(r)));
  const b = num(config, 'brightness');
  if (b) steps.push(own('brightness', 'adjustments', (r) => brightness(r, b)));
  const c = num(config, 'contrast_adjust');
  if (c) steps.push(own('contrast', 'adjustments', (r) => contrast(r, c)));
  const ev = num(config, 'exposure_ev');
  if (ev) steps.push(own('exposure', 'adjustments', (r) => exposure(r, ev)));
  const g = num(config, 'gamma');
  if (g !== null && g !== 1) steps.push(own('gamma', 'adjustments', (r) => gammaCorrection(r, g)));
  const shadows = num(config, 'shadows') ?? 0;
  const highlights = num(config, 'highlights') ?? 0;
  if (shadows !== 0 || highlights !== 0) {
    steps.push(
      own('shadows_highlights', 'adjustments', (r) => shadowsHighlights(r, shadows, highlights)),
    );
  }
  const curve = config['tone_curve_preset'];
  if (curve) steps.push(own('tone_curve', 'adjustments', (r) => toneCurve(r, String(curve))));

  // 6. Colour
  const temp = num(config, 'color_temperature');
  if (temp) steps.push(own('color_temperature', 'color', (r) => colorTemperature(r, temp)));
  const tintAmount = num(config, 'tint_adjust');
  if (tintAmount) steps.push(own('tint', 'color', (r) => tint(r, tintAmount)));
  const vib = num(config, 'vibrance');
  if (vib) steps.push(own('vibrance', 'color', (r) => vibrance(r, vib)));
  const sat = num(config, 'saturation_adjust');
  if (sat) steps.push(own('saturation', 'color', (r) => saturation(r, sat)));
  if (bool(config, 'histogram_equalization')) {
    steps.push(own('histogram_equalization', 'adjustments', (r) => histogramEqualization(r)));
  }

  // 7. Noise reduction, sharpening, dehaze
  const denoise = config['denoise_method'];
  if (denoise) {
    // One body, `denoise`, for every method: the job validator takes any text, and an unknown method is bilateral
    // (`_step_denoise`), while the history row keeps the name asked for
    const params = { method: denoise, strength: opt(config, 'denoise_strength', 50) };
    steps.push({
      name: `denoise_${String(denoise)}`,
      category: 'denoise',
      run: (raster, ctx) => runExternal('denoise', raster, ctx, params),
    });
  }
  const sharpen = num(config, 'sharpen_amount');
  if (sharpen && sharpen > 0) {
    const radius = opt(config, 'sharpen_radius', 2.0);
    const threshold = opt(config, 'sharpen_threshold', 0);
    steps.push(own('unsharp_mask', 'sharpen', (r) => unsharpMask(r, sharpen, radius, threshold)));
  }
  const clarityAmount = num(config, 'clarity');
  if (clarityAmount) steps.push(own('clarity', 'sharpen', (r) => clarity(r, clarityAmount)));
  if (bool(config, 'dehaze'))
    steps.push(externalStep('dehaze', 'lens', { strength: opt(config, 'dehaze_strength', 50) }));

  // 8. Lens corrections
  if (bool(config, 'lens_ca_removal')) {
    steps.push(
      externalStep('lens_ca_removal', 'lens', { strength: opt(config, 'lens_ca_strength', 50) }),
    );
  }
  if (bool(config, 'lens_vignette_correction')) {
    steps.push(
      externalStep('lens_vignette_correction', 'lens', {
        strength: opt(config, 'lens_vignette_strength', 50),
      }),
    );
  }
  if (bool(config, 'lens_distortion_correction')) {
    steps.push(
      externalStep('lens_distortion_correction', 'lens', {
        k1: opt(config, 'lens_distortion_k1', 0),
        k2: opt(config, 'lens_distortion_k2', 0),
      }),
    );
  }
  if (bool(config, 'purple_fringe_removal')) {
    steps.push(
      externalStep('purple_fringe_removal', 'lens', {
        strength: opt(config, 'purple_fringe_strength', 50),
      }),
    );
  }

  // 9. Scan fixes
  if (bool(config, 'despeckle'))
    steps.push(
      externalStep('despeckle', 'scan', { strength: opt(config, 'despeckle_strength', 50) }),
    );
  if (bool(config, 'dust_scratch_removal')) {
    steps.push(
      externalStep('dust_scratch_removal', 'scan', {
        radius: opt(config, 'dust_scratch_radius', 3),
        threshold: opt(config, 'dust_scratch_threshold', 20),
      }),
    );
  }
  if (bool(config, 'moire_removal'))
    steps.push(
      externalStep('moire_removal', 'scan', { strength: opt(config, 'moire_strength', 50) }),
    );
  if (bool(config, 'descreen'))
    steps.push(
      externalStep('descreen', 'scan', { strength: opt(config, 'descreen_strength', 50) }),
    );
  if (bool(config, 'auto_trim'))
    steps.push(externalStep('auto_trim', 'scan', { fuzz: opt(config, 'auto_trim_fuzz', 10) }));
  if (bool(config, 'remove_color_cast')) {
    steps.push(
      externalStep('remove_color_cast', 'scan', {
        target: opt(config, 'color_cast_target', 'auto'),
      }),
    );
  }
  if (bool(config, 'restore_faded')) {
    steps.push(
      externalStep('restore_faded', 'scan', {
        strength: opt(config, 'restore_faded_strength', 50),
      }),
    );
  }
  if (bool(config, 'binarize')) {
    steps.push(
      externalStep('binarize', 'scan', {
        method: opt(config, 'binarize_method', 'otsu'),
        blockSize: opt(config, 'binarize_block_size', 11),
      }),
    );
  }
  if (bool(config, 'invert_negative')) steps.push(externalStep('invert_negative', 'scan'));

  // 10. Watermark
  const wmText = config['watermark_text'];
  if (wmText) {
    const position = opt(config, 'watermark_position', 'bottom_right');
    const opacity = opt(config, 'watermark_opacity', 0.5);
    const colour = srgbColour(opt(config, 'watermark_color', '#ffffff'));
    steps.push(
      own('text_watermark', 'watermark', (r) =>
        textWatermark(r, { text: String(wmText), position, opacity, colour }),
      ),
    );
  }

  // 11. Background replacement or removal (no job or preset option accepts them)
  if (bool(config, 'background_replacement')) {
    steps.push(
      externalStep('background_replacement', 'background', {
        colour: srgbColour(opt(config, 'background_color', '#ffffff')),
        blurRadius: config['background_blur_radius'] || 0,
      }),
    );
  } else if (bool(config, 'background_removal')) {
    steps.push(externalStep('background_removal', 'background'));
  }

  // 12. Effects and corrections
  if (bool(config, 'film_grain')) {
    const intensity = opt(config, 'film_grain_intensity', 25);
    const size = opt(config, 'film_grain_size', 1.5);
    const colourGrain = opt(config, 'film_grain_color', true);
    steps.push(
      own('film_grain', 'effects', (r, ctx) => filmGrain(r, ctx.rng, intensity, size, colourGrain)),
    );
  }
  if (bool(config, 'red_eye_removal'))
    steps.push(own('red_eye_removal', 'corrections', (r) => removeRedEye(r)));
  if (bool(config, 'deconvolution_sharpen')) {
    steps.push(
      externalStep('deconvolution_sharpen', 'sharpen', {
        sigma: opt(config, 'deconvolution_sigma', 2.0),
        method: config['deconvolution_method'] || 'wiener',
      }),
    );
  }
  if (bool(config, 'content_dewarp')) {
    steps.push(
      externalStep('content_dewarp', 'scan', {
        strength: opt(config, 'content_dewarp_strength', 50),
      }),
    );
  }

  // 13. The modules' steps, the last that change pixels
  for (const plan of plans) steps.push(...plan.steps(config));

  // 14. DPI and quality validation (no pixel change)
  const dpi = num(config, 'dpi');
  if (dpi) {
    steps.push(
      own('set_dpi', 'output', (r, ctx) => {
        ctx.dpi = dpi;
        return r;
      }),
    );
  }
  if (bool(config, 'quality_validation')) {
    steps.push(
      externalStep('quality_validation', 'output', {
        minSsim: opt(config, 'quality_min_ssim', 0.65),
        minPsnr: opt(config, 'quality_min_psnr', 20.0),
      }),
    );
  }

  // 15. Format conversion, always last, with the optional file-size target
  const target = bool(config, 'optimize_file_size') ? num(config, 'optimize_target_bytes') : null;
  const fmt = String(opt(config, 'output_format', 'jpeg'));
  const quality = Number(opt(config, 'quality', 90));
  steps.push({
    name: 'format_conversion',
    category: 'output',
    run: (r, ctx) => convertStep(r, ctx, { fmt, quality, target, space }),
  });

  return steps.map((s) => (s.keepsAlpha || HANDLES_ALPHA.has(s.name) ? s : withAlphaSetAside(s)));
}

function applyOrientation(r: Raster, ctx: PipelineContext): Raster {
  return applyExifOrientation(r, ctx.sourceOrientation ?? 1);
}

interface ConvertOptions {
  fmt: string;
  quality: number;
  target: number | null;
  space: SpaceName;
}

/** The final step: the JPEG bytes a step handed back (JPEG output only), else a size target, else a plain encode. */
async function convertStep(r: Raster, ctx: PipelineContext, o: ConvertOptions): Promise<Encoded> {
  const isJpeg = ['jpeg', 'jpg'].includes(o.fmt.toLowerCase());
  const icc = profileBytes(o.space);
  const params: StepParams = { format: o.fmt, quality: o.quality };
  if (icc) params['icc_profile'] = o.space;
  const edit = (await ctx.outputEdit?.(r, isJpeg ? 'jpeg' : o.fmt)) ?? null;

  let result: Encoded;
  if (ctx.encodedJpeg && isJpeg) {
    Object.assign(params, ctx.encodedJpeg.params);
    let bytes: Uint8Array = ctx.encodedJpeg.bytes;
    if (edit) bytes = edit(bytes);
    if (icc) bytes = insertIccIntoJpeg(bytes, icc);
    result = { bytes, contentType: 'image/jpeg' };
  } else if (o.target && SIZE_TARGET_FORMATS.has(o.fmt.toLowerCase())) {
    const found = await encodeToTargetSize(r, {
      format: o.fmt,
      targetBytes: o.target,
      maxQuality: o.quality,
      dpi: ctx.dpi ?? null,
      edit,
      icc,
      signal: ctx.signal,
    });
    ctx.qualityUsed = found.qualityUsed;
    params['quality'] = found.qualityUsed;
    params['target_bytes'] = o.target;
    params['met_target'] = found.bytes.length <= o.target;
    result = { bytes: found.bytes, contentType: found.contentType };
  } else {
    result = await convertFormat(r, {
      format: o.fmt,
      quality: o.quality,
      dpi: ctx.dpi ?? null,
      edit,
      icc,
    });
  }
  ctx.stepParams = params;
  return result;
}

/** Run the steps in order. A step may leave parameters in `ctx.stepParams`; they become its history row's. */
export async function runPipeline(
  raster: Raster,
  steps: readonly PipelineStep[],
  ctx: PipelineContext,
): Promise<PipelineResult> {
  let current = raster;
  let encoded: Encoded | null = null;
  const history: HistoryEntry[] = [];
  for (const step of steps) {
    if (ctx.signal.aborted) throw new StepError('The job was cancelled.');
    const started = performance.now();
    ctx.stepParams = undefined;
    const result = await step.run(current, ctx);
    if ('bytes' in result) encoded = result;
    else current = result;
    history.push({
      operation: step.name,
      category: step.category,
      parameters: ctx.stepParams ?? {},
      durationMs: Math.round(performance.now() - started),
    });
  }
  return { raster: current, encoded, history };
}
