// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// compose_pipeline: the order, the alpha rule, the registry for steps other packages own, the format step.
import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';
import {
  composePipeline,
  registerEyeDetector,
  registerStep,
  runPipeline,
  unregisterStep,
  withAlphaSetAside,
  StepError,
  getStep,
  type Options,
  type PipelineStep,
  type Raster,
} from '../src/index.js';
import { context, pattern, sample, solid, stampPlan } from './helpers.js';

const names = (o: Options) => composePipeline(o).map((s) => s.name);
afterEach(() => {
  for (const n of ['deskew', 'upscale', 'denoise', 'quality_validation']) unregisterStep(n);
  registerEyeDetector(null);
});

describe('the order', () => {
  it('has format conversion alone for no options, and always last', () => {
    expect(names({})).toEqual(['format_conversion']);
    const all: Options = {
      auto_orient: true,
      rotation_fixed: 90,
      rotation_angle: 5,
      flip_horizontal: true,
      flip_vertical: true,
      deskew: true,
      crop_mode: 'aspect_ratio',
      crop_aspect_ratio: '1:1',
      target_width: 100,
      upscale_scale: 2,
      circle_crop: true,
      border_width: 3,
      aspect_ratio_pad: '1:1',
      auto_levels: true,
      auto_contrast: true,
      auto_white_balance: true,
      brightness: 5,
      contrast_adjust: 5,
      exposure_ev: 1,
      gamma: 2,
      shadows: 5,
      tone_curve_preset: 's_curve',
      color_temperature: 5,
      tint_adjust: 5,
      vibrance: 5,
      saturation_adjust: 5,
      histogram_equalization: true,
      denoise_method: 'nlm',
      sharpen_amount: 50,
      clarity: 5,
      dehaze: true,
      lens_ca_removal: true,
      lens_vignette_correction: true,
      lens_distortion_correction: true,
      purple_fringe_removal: true,
      despeckle: true,
      dust_scratch_removal: true,
      moire_removal: true,
      descreen: true,
      auto_trim: true,
      remove_color_cast: true,
      restore_faded: true,
      binarize: true,
      invert_negative: true,
      watermark_text: 'x',
      film_grain: true,
      red_eye_removal: true,
      deconvolution_sharpen: true,
      content_dewarp: true,
      stamp: true,
      stamp_tone: true,
      stamp_note: true,
      stamp_jpeg: true,
      dpi: 300,
      quality_validation: true,
    };
    const list = composePipeline(all, [stampPlan]).map((s) => s.name);
    expect(list[list.length - 1]).toBe('format_conversion');
    const order = [
      'auto_orient',
      'rotate_fixed',
      'rotate_arbitrary',
      'flip_horizontal',
      'deskew',
      'crop',
      'resize',
      'upscale',
      'circle_crop',
      'border',
      'aspect_ratio_pad',
      'auto_levels',
      'brightness',
      'shadows_highlights',
      'tone_curve',
      'color_temperature',
      'histogram_equalization',
      'denoise_nlm',
      'unsharp_mask',
      'clarity',
      'dehaze',
      'lens_ca_removal',
      'despeckle',
      'invert_negative',
      'text_watermark',
      'film_grain',
      'red_eye_removal',
      'deconvolution_sharpen',
      'content_dewarp',
      'stamp',
      'stamp_tone',
      'stamp_note',
      'stamp_jpeg',
      'set_dpi',
      'quality_validation',
      'format_conversion',
    ];
    expect(order.map((n) => list.indexOf(n))).toEqual(
      [...order.map((n) => list.indexOf(n))].sort((a, b) => a - b),
    );
    expect(list.filter((n) => !order.includes(n)).length).toBeGreaterThan(10);
    expect(new Set(list).size).toBe(list.length);
  });

  it('reads null options as unset and unknown keys as nothing', () => {
    expect(
      names({
        brightness: null,
        target_width: null,
        resize_mode: null,
        bogus: 1,
        gamma: 1,
        shadows: 0,
      }),
    ).toEqual(['format_conversion']);
    expect(names({ target_height: 40 })).toEqual(['resize', 'format_conversion']);
    expect(names({ crop_mode: 'face_aware' })).toEqual(['face_aware_crop', 'format_conversion']);
    expect(names({ crop_mode: 'aspect_ratio' })).toEqual(['format_conversion']);
    expect(names({ upscale_scale: 5 })).toEqual(['format_conversion']);
    expect(names({ background_replacement: true, background_removal: true })).toEqual([
      'background_replacement',
      'format_conversion',
    ]);
    expect(names({ background_removal: true })).toEqual([
      'background_removal',
      'format_conversion',
    ]);
    expect(names({ rotation_angle: 0 })).toEqual(['format_conversion']);
  });
});

describe('running it', () => {
  it('keeps the alpha through a colour-only step and records one history row per step', async () => {
    const steps = composePipeline({ brightness: 40, border_width: 2, output_format: 'png' });
    const r = pattern(20, 10, 4);
    const out = await runPipeline(r, steps, context());
    expect(out.history.map((h) => h.operation)).toEqual([
      'border',
      'brightness',
      'format_conversion',
    ]);
    expect(out.history[1]!.category).toBe('adjustments');
    expect(out.raster.channels).toBe(4);
    expect(sample(out.raster, 2 + 3, 2 + 1)[3]).toBe(sample(r, 3, 1)[3]);
    expect(out.encoded?.contentType).toBe('image/png');
    expect(out.history[2]!.parameters).toMatchObject({ format: 'png', quality: 90 });
  });

  it('refuses a wrapped step that changes the size, and passes an encoded result straight through', async () => {
    const grow: PipelineStep = {
      name: 'grow',
      category: 'x',
      run: async (r) => ({
        ...r,
        width: r.width + 1,
        data: new Uint8Array((r.width + 1) * r.height * 3),
        channels: 3,
      }),
    };
    await expect(withAlphaSetAside(grow).run(pattern(4, 4, 4), context())).rejects.toThrow(
      'Step grow changed the image size, so it must handle the alpha channel itself.',
    );
    const enc: PipelineStep = {
      name: 'e',
      category: 'x',
      run: async () => ({ bytes: new Uint8Array(1), contentType: 't' }),
    };
    expect(await withAlphaSetAside(enc).run(pattern(2, 2, 4), context())).toEqual({
      bytes: new Uint8Array(1),
      contentType: 't',
    });
    const flat = pattern(3, 3);
    const same: PipelineStep = { name: 's', category: 'x', run: async (r) => r };
    expect(await withAlphaSetAside(same).run(flat, context())).toBe(flat);
    const four: PipelineStep = {
      name: 'f',
      category: 'x',
      run: async (r) => ({ ...r, channels: 4, data: new Uint8Array(r.width * r.height * 4) }),
    };
    expect(
      ((await withAlphaSetAside(four).run(pattern(3, 3, 4), context())) as Raster).channels,
    ).toBe(4);
  });

  it('stops at a cancelled signal', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(
      runPipeline(pattern(4, 4), composePipeline({}), context({ signal: ac.signal })),
    ).rejects.toThrow('The job was cancelled.');
  });

  it('leaves a source it was told is upright, and turns one on its own by the orientation it is given', async () => {
    const steps = composePipeline({ auto_orient: true });
    const r = pattern(6, 4);
    expect((await runPipeline(r, steps.slice(0, 1), context({ sourceUpright: true }))).raster).toBe(
      r,
    );
    const turned = await runPipeline(
      r,
      steps.slice(0, 1),
      context({ sourceUpright: false, sourceOrientation: 6 }),
    );
    expect([turned.raster.width, turned.raster.height]).toEqual([4, 6]);
    const none = await runPipeline(r, steps.slice(0, 1), context({ sourceUpright: false }));
    expect(none.raster).toBe(r);
  });

  it('records fit_down\'s "not enlarged" and the upscale fallback', async () => {
    const out = await runPipeline(
      pattern(30, 20),
      composePipeline({ target_width: 90, resize_mode: 'fit_down', upscale_scale: 2 }).slice(0, 2),
      context(),
    );
    expect(out.history[0]!.parameters).toEqual({ enlarged: false, kept: [30, 20] });
    expect(out.history[1]!.parameters).toEqual({
      scale: 2,
      backend: 'lanczos',
      reason: 'model unavailable',
    });
    expect(out.raster.width).toBe(60);
  });

  it('hands the registered upscale body the scale, and its parameters reach the history', async () => {
    registerStep('upscale', async (r, ctx, params) => {
      ctx.stepParams = { backend: 'onnx' };
      return {
        ...r,
        width: r.width * Number(params['scale']),
        data: new Uint8Array(r.width * 3 * r.height * 3),
      };
    });
    expect(getStep('upscale')).toBeDefined();
    const out = await runPipeline(
      pattern(10, 10),
      composePipeline({ upscale_scale: 3 }).slice(0, 1),
      context(),
    );
    expect(out.history[0]!.parameters).toEqual({ scale: 3, backend: 'onnx' });
    await expect(
      runPipeline(
        pattern(4000, 4000),
        composePipeline({ upscale_scale: 4 }).slice(0, 1),
        context(),
      ),
    ).rejects.toThrow('Upscale x4 of a 4000x4000 image is refused');
  });

  it('fails a step nobody registered, and runs one that is', async () => {
    await expect(
      runPipeline(pattern(4, 4), composePipeline({ deskew: true }), context()),
    ).rejects.toThrow(new StepError("The processing step 'deskew' is not available."));
    registerStep('deskew', async (r) => ({
      ...r,
      width: r.width - 1,
      data: r.data.slice(0, (r.width - 1) * r.height * 3),
    }));
    registerStep('denoise', async (r, _c, p) => {
      expect(p).toEqual({ method: 'nlm', strength: 50 });
      return r;
    });
    const out = await runPipeline(
      pattern(4, 4),
      composePipeline({ deskew: true, denoise_method: 'nlm' }).slice(0, 2),
      context(),
    );
    expect(out.raster.width).toBe(3);
    // the history row keeps the method's name
    expect(out.history.map((h) => h.operation)).toEqual(['deskew', 'denoise_nlm']);
  });

  it('sets the DPI for the encoder', async () => {
    const out = await runPipeline(
      pattern(8, 8),
      composePipeline({ dpi: 150, output_format: 'png' }),
      context(),
    );
    expect((await sharp(Buffer.from(out.encoded!.bytes)).metadata()).density).toBe(150);
  });

  it('meets a size target and records what it chose', async () => {
    const steps = composePipeline({
      output_format: 'webp',
      quality: 95,
      optimize_file_size: true,
      optimize_target_bytes: 1500,
    });
    const ctx = context();
    const out = await runPipeline(pattern(120, 90), steps, ctx);
    const row = out.history.at(-1)!.parameters;
    expect(row).toMatchObject({ target_bytes: 1500 });
    expect(ctx.qualityUsed).toBe(row['quality']);
    expect(row['met_target']).toBe(out.encoded!.bytes.length <= 1500);
  });
});

describe('colour in the working space', () => {
  it('converts the colours users give (border, pad, watermark, circle background) into it', async () => {
    const out = await runPipeline(
      solid(8, 8, [10, 10, 10]),
      composePipeline({
        color_profile: 'display_p3',
        border_width: 2,
        border_color: '#ff0000',
      }).slice(0, 1),
      context(),
    );
    const corner = sample(out.raster, 0, 0);
    expect(corner[0]).toBeGreaterThan(230);
    expect(corner[1]).toBeGreaterThan(40);
    const flat = await runPipeline(
      solid(8, 8, [10, 10, 10]),
      composePipeline({
        circle_crop: true,
        output_format: 'jpeg',
        circle_crop_background: '#00ff00',
      }).slice(0, 1),
      context(),
    );
    expect(sample(flat.raster, 0, 0)).toEqual([0, 255, 0]);
    const unflat = await runPipeline(
      solid(8, 8, [10, 10, 10]),
      composePipeline({ circle_crop: true, output_format: 'png' }).slice(0, 1),
      context(),
    );
    expect(unflat.raster.channels).toBe(4);
  });
});

describe('quality validation and the watermark options', () => {
  it('hands the quality step its thresholds and runs the watermark with the option colour', async () => {
    registerStep('quality_validation', async (r, _c, p) => {
      expect(p).toEqual({ minSsim: 0.7, minPsnr: 25 });
      return r;
    });
    const out = await runPipeline(
      solid(80, 40, [0, 0, 0]),
      composePipeline({
        quality_validation: true,
        quality_min_ssim: 0.7,
        quality_min_psnr: 25,
        watermark_text: 'Hi',
        watermark_color: '#ff0000',
        watermark_opacity: 1,
      }).slice(0, 2),
      context(),
    );
    expect(out.history.map((h) => h.operation)).toEqual(['text_watermark', 'quality_validation']);
    const d = out.raster.data as Uint8Array;
    let red = 0;
    for (let i = 0; i < d.length; i += 3) if (d[i]! > 100 && d[i + 1] === 0) red++;
    expect(red).toBeGreaterThan(5);
  });
});
