// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The steps a module adds to the pipeline (`PipelinePlan`), with a made-up module: their place, the alpha
// rule, their memory, and what a step may hand back: the output as JPEG bytes (`encodedJpeg`) and an edit of the encoded
// output (`outputEdit`).
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  admit,
  composePipeline,
  convertFormat,
  encodeToTargetSize,
  estimateJob,
  insertIccIntoJpeg,
  profileBytes,
  registerStep,
  runPipeline,
  StepError,
  type Options,
  type OutputEdit,
  type PipelinePlan,
  type Raster,
} from '../src/index.js';
import {
  append,
  context,
  fixture,
  pattern,
  registerStamps,
  sample,
  stampPlan,
  type StampBodies,
} from './helpers.js';

let unregister = () => {};
const stamps = (bodies: StampBodies = {}) => {
  unregister();
  unregister = registerStamps(bodies);
};
beforeEach(() => stamps());
afterEach(() => unregister());

const steps = (options: Options, plans: readonly PipelinePlan[] = [stampPlan]) =>
  composePipeline(options, plans);
const names = (options: Options, plans?: readonly PipelinePlan[]) =>
  steps(options, plans).map((s) => s.name);

/** Runs `options` over a small picture. */
const run = (options: Options, over: Parameters<typeof context>[0] = {}, raster = pattern(8, 8)) =>
  runPipeline(raster, steps(options), context(over));

/** JPEG bytes the pipeline's own encoder did not write. */
const JPEG = new Uint8Array(fixture('gradient.jpg'));
const broken: OutputEdit = () => {
  throw new StepError('the change failed');
};

describe("a module's steps in the pipeline", () => {
  it('run after the effects and before the DPI, the quality check and the format', () => {
    expect(
      names({
        content_dewarp: true,
        film_grain: true,
        stamp: true,
        stamp_note: true,
        dpi: 300,
        quality_validation: true,
      }),
    ).toEqual([
      'film_grain',
      'content_dewarp',
      'stamp',
      'stamp_note',
      'set_dpi',
      'quality_validation',
      'format_conversion',
    ]);
  });

  it("follow the plans' order, and an option no plan reads adds nothing", () => {
    const second: PipelinePlan = {
      steps: (options) =>
        options['frame'] ? [{ name: 'frame', category: 'frames', run: async (r) => r }] : [],
    };
    const options = { stamp: true, frame: true };
    expect(names(options, [stampPlan, second])).toEqual(['stamp', 'frame', 'format_conversion']);
    expect(names(options, [second, stampPlan])).toEqual(['frame', 'stamp', 'format_conversion']);
    expect(names(options, [])).toEqual(['format_conversion']);
  });

  it('are handed the parameters their plan read, and record their own row', async () => {
    const seen: unknown[] = [];
    registerStep('stamp', async (raster, ctx, params) => {
      seen.push(params);
      ctx.stepParams = { inked: true };
      return raster;
    });
    const { history } = await run({ stamp: true, stamp_ink: 'red' });
    expect(seen).toEqual([{ ink: 'red' }]);
    expect(history[0]).toMatchObject({
      operation: 'stamp',
      category: 'stamps',
      parameters: { inked: true },
    });
  });

  it('get the alpha when they say they keep it; any other runs on RGB and the alpha comes back', async () => {
    const channels: Record<string, number> = {};
    const paint = (name: string) => async (raster: Raster) => {
      channels[name] = raster.channels;
      return { ...raster, data: (raster.data as Uint8Array).map(() => 7) };
    };
    registerStep('stamp', paint('stamp'));
    registerStep('stamp_tone', paint('stamp_tone'));
    const source = pattern(8, 8, 4);
    const tone = await run({ stamp_tone: true, output_format: 'png' }, {}, source);
    expect(sample(tone.raster, 3, 2)).toEqual([7, 7, 7, sample(source, 3, 2)[3]]);
    const stamp = await run({ stamp: true, output_format: 'png' }, {}, source);
    expect(sample(stamp.raster, 3, 2)).toEqual([7, 7, 7, 7]);
    expect(channels).toEqual({ stamp: 4, stamp_tone: 3 });
  });

  it('may change the size only when they keep the alpha themselves', async () => {
    const half = async (raster: Raster) => ({
      ...raster,
      height: raster.height / 2,
      data: (raster.data as Uint8Array).slice(0, raster.data.length / 2),
    });
    registerStep('stamp', half);
    registerStep('stamp_tone', half);
    const options = { output_format: 'png' };
    const kept = await run({ ...options, stamp: true }, {}, pattern(8, 8, 4));
    expect([kept.raster.width, kept.raster.height]).toEqual([8, 4]);
    await expect(run({ ...options, stamp_tone: true }, {}, pattern(8, 8, 4))).rejects.toThrow(
      'Step stamp_tone changed the image size',
    );
  });

  it("fail the image when the plan names a step whose body isn't registered", async () => {
    unregister();
    await expect(run({ stamp: true })).rejects.toThrow("The processing step 'stamp' is not");
  });
});

describe("a module's memory", () => {
  it('is the heaviest step when it is the most, and only for a plan that is given', () => {
    const price = (options: Options, plans: readonly PipelinePlan[] = [stampPlan]) =>
      estimateJob(6000, 4000, options, plans).bytesPerPixel;
    expect(price({ stamp: true })).toBe(24);
    expect(price({ stamp: true }, [])).toBe(8);
    // a step that holds nothing, and one lighter than the engine's own
    expect(price({ stamp_note: true })).toBe(8);
    expect(price({ stamp: true, sharpen_amount: 100 })).toBe(24);
    expect(price({ stamp: true, denoise_method: 'tv' })).toBe(40);
    expect(price({ stamp: true }, [stampPlan, { steps: () => [] }])).toBe(24);
  });

  it('counts in the admission, before anything is decoded', () => {
    const { peakBytes } = estimateJob(6000, 4000, { stamp: true }, [stampPlan]);
    const budget = peakBytes - 1;
    expect(admit(6000, 4000, { stamp: true }, peakBytes, [stampPlan]).peakBytes).toBe(peakBytes);
    expect(admit(6000, 4000, { stamp: true }, budget).width).toBe(6000);
    try {
      admit(6000, 4000, { stamp: true }, budget, [stampPlan]);
      expect.unreachable('a job over its memory is refused');
    } catch (error) {
      expect(error).toMatchObject({ code: 'memory_estimate' });
    }
  });
});

describe('JPEG bytes a step hands back are the JPEG output', () => {
  const encoded = { stamp_jpeg: true };
  beforeEach(() => stamps({ jpeg: JPEG }));

  it.each(['jpeg', 'jpg', 'JPEG'])(
    '%s: byte for byte, with its parameters in the row',
    async (format) => {
      const out = await run({ ...encoded, output_format: format });
      expect(Buffer.from(out.encoded!.bytes).equals(JPEG)).toBe(true);
      expect(out.encoded!.contentType).toBe('image/jpeg');
      expect(out.history.at(-1)!.parameters).toEqual({ format, quality: 90, stamped: true });
    },
  );

  it('with the working space profile spliced in, not encoded again', async () => {
    const out = await run({ ...encoded, color_profile: 'display_p3' });
    const icc = profileBytes('display_p3')!;
    expect(Buffer.from(out.encoded!.bytes).equals(insertIccIntoJpeg(JPEG, icc))).toBe(true);
    expect((await sharp(Buffer.from(out.encoded!.bytes)).metadata()).icc?.length).toBe(icc.length);
    expect(out.history.at(-1)!.parameters).toMatchObject({
      stamped: true,
      icc_profile: 'display_p3',
    });
  });

  it('takes no DPI and no size target', async () => {
    const ctx = context();
    const { encoded: out, history } = await runPipeline(
      pattern(8, 8),
      steps({ ...encoded, dpi: 300, optimize_file_size: true, optimize_target_bytes: 10 }),
      ctx,
    );
    expect(Buffer.from(out!.bytes).equals(JPEG)).toBe(true);
    expect(history.at(-1)!.parameters['target_bytes']).toBeUndefined();
    expect(ctx.qualityUsed).toBeUndefined();
  });

  it('is nothing to any other format', async () => {
    const out = await run({ ...encoded, output_format: 'png' });
    expect(out.encoded!.contentType).toBe('image/png');
    expect(out.history.at(-1)!.parameters).toEqual({ format: 'png', quality: 90 });
  });

  it('is edited before the profile goes in', async () => {
    const order: number[] = [];
    stamps({
      jpeg: JPEG,
      note: async () => (bytes) => {
        order.push(bytes.length);
        return append(5)(bytes);
      },
    });
    const icc = profileBytes('adobe_rgb')!;
    const options = { ...encoded, stamp_note: true };
    const tagged = await run({ ...options, color_profile: 'adobe_rgb' });
    expect(order).toEqual([JPEG.length]);
    expect(Buffer.from(tagged.encoded!.bytes).equals(insertIccIntoJpeg(append(5)(JPEG), icc))).toBe(
      true,
    );
    const plain = await run(options);
    expect(Buffer.from(plain.encoded!.bytes).equals(append(5)(JPEG))).toBe(true);
  });
});

describe('an edit of the output', () => {
  const FORMATS = ['jpeg', 'png', 'webp', 'avif'];

  it.each(FORMATS)('%s: gets the encoded file, density included, once', async (format) => {
    const plain = await run({ dpi: 150, output_format: format });
    const seen: Uint8Array[] = [];
    stamps({
      note: async () => (bytes) => {
        seen.push(bytes);
        return append(9)(bytes);
      },
    });
    const out = await run({ stamp_note: true, dpi: 150, output_format: format });
    expect(seen).toHaveLength(1);
    expect(Buffer.from(seen[0]!).equals(plain.encoded!.bytes)).toBe(true);
    expect(Buffer.from(out.encoded!.bytes).equals(append(9)(plain.encoded!.bytes))).toBe(true);
  });

  it('is made once, from the final pixels and the format', async () => {
    const made: [number, number, string][] = [];
    stamps({
      note: async (raster, format) => {
        made.push([raster.width, raster.height, format]);
        return null;
      },
    });
    const none = await run({ stamp_note: true, target_width: 4, output_format: 'jpg' });
    await run({ stamp_note: true, output_format: 'webp' });
    expect(made).toEqual([
      [4, 4, 'jpeg'],
      [8, 8, 'webp'],
    ]);
    // null: the file as the encoder wrote it
    const plain = await run({ target_width: 4, output_format: 'jpg' });
    expect(Buffer.from(none.encoded!.bytes).equals(plain.encoded!.bytes)).toBe(true);
  });

  it('counts toward a size target, in the encoder', async () => {
    const r = pattern(300, 200);
    const target = { format: 'jpeg', targetBytes: 10_000_000 };
    const plain = await encodeToTargetSize(r, target);
    const edited = await encodeToTargetSize(r, { ...target, edit: append(900) });
    expect(edited.bytes.length).toBe(plain.bytes.length + 900);
  });

  it('counts toward a size target, in the pipeline: a lower quality makes room for it', async () => {
    const r = pattern(300, 200);
    const TARGET = 12_000;
    const options = {
      output_format: 'jpeg',
      quality: 95,
      optimize_file_size: true,
      optimize_target_bytes: TARGET,
    };
    const plain = await run(options, {}, r);
    stamps({ note: async () => append(3000) });
    const edited = await run({ ...options, stamp_note: true }, {}, r);
    for (const { encoded, history } of [plain, edited]) {
      expect(encoded!.bytes.length).toBeLessThanOrEqual(TARGET);
      expect(history.at(-1)!.parameters).toMatchObject({ met_target: true });
    }
    const quality = (result: typeof plain) => Number(result.history.at(-1)!.parameters['quality']);
    expect(quality(edited)).toBeLessThan(quality(plain));
    expect(edited.encoded!.bytes.subarray(-3000).every((byte) => byte === 0)).toBe(true);
  });

  it('that throws fails the image, in every format and in the size search', async () => {
    for (const format of FORMATS) {
      const r = pattern(16, 16);
      await expect(convertFormat(r, { format, edit: broken })).rejects.toThrow('the change failed');
      await expect(
        encodeToTargetSize(r, { format, targetBytes: 100_000, edit: broken }),
      ).rejects.toThrow('the change failed');
    }
    stamps({ jpeg: JPEG, note: async () => broken });
    for (const options of [
      { output_format: 'png' },
      { output_format: 'jpeg' },
      { output_format: 'jpeg', stamp_jpeg: true },
      { output_format: 'webp', optimize_file_size: true, optimize_target_bytes: 9000 },
    ])
      await expect(run({ stamp_note: true, ...options })).rejects.toBeInstanceOf(StepError);
  });

  it('that cannot be made fails the image too', async () => {
    stamps({
      note: async () => {
        throw new StepError('the change failed');
      },
    });
    for (const format of FORMATS)
      await expect(run({ stamp_note: true, output_format: format })).rejects.toThrow(
        'the change failed',
      );
  });
});
