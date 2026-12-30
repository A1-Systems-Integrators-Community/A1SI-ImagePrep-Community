// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { withinBudget } from '@imageprep/testkit';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_LIMITS,
  ImageSafetyError,
  StepError,
  admit,
  aspectRatioPad,
  checkOutputSize,
  estimateJob,
  getLimits,
  parsePadRatio,
  plannedSize,
  parseWholeNumber,
  rotatedSize,
  setLimits,
  validateFileSize,
  validateImageDimensions,
} from '../src/index.js';
import { NumberOverflowError, parseBigInt, roundToDigits, trueDivide } from '../src/util.js';
import { solid } from './helpers.js';

afterEach(() => setLimits({ ...DEFAULT_LIMITS }));

/** What `f` threw, or null: an assertion on it fails when nothing was thrown. */
function refusalOf(f: () => void): unknown {
  try {
    f();
  } catch (error) {
    return error;
  }
  return null;
}

describe('the upload limits', () => {
  it('refuse a size past the dimension, with the message and code', () => {
    expect(() => validateImageDimensions(10001, 10)).toThrow(
      'Image dimensions 10001x10 exceed the maximum allowed dimension of 10000px.',
    );
    expect(refusalOf(() => validateImageDimensions(10000, 10000))).toMatchObject({
      message:
        'Image has 100,000,000 pixels (10000x10000), which exceeds the maximum of 50,000,000 pixels.',
      code: 'too_many_pixels',
    });
    expect(() => validateImageDimensions(7000, 7000)).not.toThrow(); // 49 MP
  });

  it('refuse a zero side (invalid_dimensions)', () => {
    expect(refusalOf(() => validateImageDimensions(0, 5))).toMatchObject({
      code: 'invalid_dimensions',
    });
  });

  it('refuse a file past the size limit', () => {
    expect(() => validateFileSize(51 * 1024 * 1024)).toThrow(
      'File size 51.0MB exceeds the maximum allowed size of 50MB.',
    );
    expect(() => validateFileSize(100, 50)).toThrow(ImageSafetyError);
    expect(() => validateFileSize(100, 200)).not.toThrow();
  });

  it('can be set, as the settings can', () => {
    setLimits({ maxPixels: 100 });
    expect(getLimits().maxPixels).toBe(100);
    expect(() => validateImageDimensions(11, 10)).toThrow(/exceeds the maximum of 100 pixels/);
  });

  it('refuse a step result as "<what> is refused: <limit>"', () => {
    expect(() => checkOutputSize(20000, 5, 'Resize to 20000x5')).toThrow(
      new StepError(
        'Resize to 20000x5 is refused: Image dimensions 20000x5 exceed the maximum allowed dimension of 10000px.',
      ),
    );
    expect(() => checkOutputSize(100, 100, 'x')).not.toThrow();
  });

  it('knows the canvas of a rotation (90 degrees is exact, not a pixel more)', () => {
    expect(rotatedSize(300, 200, 90)).toEqual([200, 300]);
    expect(rotatedSize(300, 200, 0)).toEqual([300, 200]);
    expect(rotatedSize(100, 100, 45)).toEqual([142, 142]);
  });
});

describe('the pre-admission estimate', () => {
  it('follows the steps that change the size', () => {
    expect(plannedSize(4000, 3000, {})).toEqual([4000, 3000]);
    expect(plannedSize(4000, 3000, { rotation_fixed: 90 })).toEqual([3000, 4000]);
    expect(plannedSize(400, 300, { rotation_angle: 45 })).toEqual([495, 495]);
    expect(plannedSize(400, 300, { rotation_angle: 45, rotation_expand: false })).toEqual([
      400, 300,
    ]);
    expect(plannedSize(4000, 3000, { target_width: 1000, resize_mode: 'fit' })).toEqual([
      1000, 750,
    ]);
    expect(plannedSize(4000, 3000, { target_height: 600 })).toEqual([800, 600]);
    expect(
      plannedSize(4000, 3000, { target_width: 500, target_height: 500, resize_mode: 'fit' }),
    ).toEqual([500, 375]);
    expect(plannedSize(900, 600, { target_width: 1920, resize_mode: 'fit_down' })).toEqual([
      900, 600,
    ]);
    expect(plannedSize(900, 600, { target_width: 450, resize_mode: 'fit_down' })).toEqual([
      450, 300,
    ]);
    expect(
      plannedSize(900, 600, { target_width: 300, target_height: 300, resize_mode: 'fill' }),
    ).toEqual([300, 300]);
    expect(plannedSize(900, 600, { target_width: 300, resize_mode: 'exact' })).toEqual([300, 200]);
    expect(plannedSize(900, 600, { target_height: 300, resize_mode: 'exact' })).toEqual([450, 300]);
    expect(plannedSize(900, 600, { target_width: 50, resize_mode: 'percent' })).toEqual([450, 300]);
    expect(plannedSize(900, 600, { resize_mode: 'percent' })).toEqual([900, 600]);
    expect(plannedSize(900, 600, { upscale_scale: 2, border_width: 10 })).toEqual([1820, 1220]);
    expect(plannedSize(900, 600, { upscale_scale: 7 })).toEqual([900, 600]);
  });

  it('pads exactly when the pad step does: one integer parser on each side', () => {
    // each of these pads (the parse strips whitespace, takes a sign, underscores and any decimal digits)
    // U+0661 U+0666 : U+0669 is "16:9" in Arabic-Indic digits; U+3000 is the ideographic space
    for (const ratio of [
      ' 16 :9',
      '+16:9',
      '16000:9000',
      '1_6:9',
      '\u0661\u0666:\u0669',
      '16:9\u3000',
    ]) {
      expect(parsePadRatio(ratio)).not.toBeNull();
      expect(plannedSize(900, 900, { aspect_ratio_pad: ratio })).toEqual([1600, 900]);
      const padded = aspectRatioPad(solid(90, 90, [0, 0, 0]), ratio);
      expect([padded.width, padded.height]).toEqual([160, 90]);
    }
    // and these leave the image as it is (not an integer, or a side is not positive)
    for (const ratio of [
      '16_:9',
      '1__6:9',
      '\u001c16:9', // a separator str.isspace() takes and int() refuses
      '\ufeff16:9', // the byte order mark, which JavaScript's trim() strips and int() refuses
      '16:9:1',
      '16:0',
      '-16:9',
      '1 6:9',
      '16',
    ]) {
      expect(parsePadRatio(ratio)).toBeNull();
      expect(plannedSize(900, 600, { aspect_ratio_pad: ratio })).toEqual([900, 600]);
    }
    expect(parseWholeNumber('9'.repeat(4301))).toBeNull(); // past the digit cap
    expect(parseWholeNumber('9'.repeat(4300))).toBe(Infinity); // within the cap; as a double it is past the largest
    expect(parseWholeNumber(`1${'_0'.repeat(4299)}`)).toBe(Infinity); // underscores do not count toward the cap
    expect(parseWholeNumber(`1${'_0'.repeat(4300)}`)).toBeNull();
    expect(parseWholeNumber('\u{1D7D9}'.repeat(4301))).toBeNull(); // astral digits count once each
    expect(parseWholeNumber('𝟙')).toBe(1); // MATHEMATICAL DOUBLE-STRUCK DIGIT ONE
    // the crop parses as `parse_aspect_ratio` does: a ratio the crop step refuses plans no crop
    expect(
      plannedSize(900, 600, { crop_mode: 'aspect_ratio', crop_aspect_ratio: ' 1:1 ' }),
    ).toEqual([600, 600]);
    expect(plannedSize(900, 600, { crop_mode: 'aspect_ratio', crop_aspect_ratio: '+1:1' })).toEqual(
      [900, 600],
    );
  });

  it('stops counting digits at the cap, before it allocates anything per character', () => {
    // a 2^24-digit string would take seconds and hundreds of MB to spread into an array; counting stops at 4301
    const huge = '1'.repeat(1 << 24);
    // best of three: a stalled run is not a failure, a per-character allocation would be slow every time
    withinBudget(() => {
      expect(parseWholeNumber(huge)).toBeNull();
      expect(parseBigInt(huge)).toBeNull();
    }, 2000);
  });

  it('divides huge sides exactly, as integers', () => {
    const n = '9'.repeat(400); // 400 digits: Infinity as a double, so Infinity / Infinity would be NaN
    expect(parsePadRatio(`${n}:${n}`)).toBe(1);
    expect(plannedSize(900, 600, { aspect_ratio_pad: `${n}:${n}` })).toEqual([900, 900]);
    const square = aspectRatioPad(solid(90, 60, [0, 0, 0]), `${n}:${n}`);
    expect([square.width, square.height]).toEqual([90, 90]);
    expect(parsePadRatio(`2${'0'.repeat(399)}:1${'0'.repeat(399)}`)).toBe(2);
    // a subnormal, rounded once (JavaScript parses a decimal string with correct rounding)
    expect(parsePadRatio(`1:3${'0'.repeat(320)}`)).toBe(Number(`3.${'3'.repeat(30)}e-321`));
    expect(parsePadRatio(`1:1${'0'.repeat(400)}`)).toBe(0); // underflows to 0.0
    // OverflowError: the pad step fails, and the size plan pads nothing
    expect(() => parsePadRatio(`1${'0'.repeat(400)}:1`)).toThrow(NumberOverflowError);
    expect(() => aspectRatioPad(solid(9, 9, [0, 0, 0]), `1${'0'.repeat(400)}:1`)).toThrow(
      'integer division result too large for a float',
    );
    expect(plannedSize(900, 600, { aspect_ratio_pad: `1${'0'.repeat(400)}:1` })).toEqual([
      900, 600,
    ]);
    // 0.0 and a ratio whose product overflows fail
    expect(() => aspectRatioPad(solid(9, 9, [0, 0, 0]), `1:1${'0'.repeat(400)}`)).toThrow(
      'float division by zero',
    );
    expect(() => aspectRatioPad(solid(9, 9, [0, 0, 0]), `1${'0'.repeat(308)}:1`)).toThrow(
      'cannot convert float infinity to integer',
    );
    expect(plannedSize(900, 600, { aspect_ratio_pad: `1:1${'0'.repeat(400)}` })).toEqual([
      900, 600,
    ]);
    // a subnormal ratio on the letterbox branch: 9 / 3.3e-321 is inf, which is no size
    expect(() => aspectRatioPad(solid(9, 9, [0, 0, 0]), `1:3${'0'.repeat(320)}`)).toThrow(
      'cannot convert float infinity to integer',
    );
  });

  it('rounds to digits: exact ties to even, the rest to the nearest', () => {
    // each value is the exact half-even result
    const cases: [number, number, number][] = [
      [0.03125, 4, 0.0312],
      [-0.03125, 4, -0.0312],
      [0.125, 2, 0.12],
      [0.375, 2, 0.38],
      [2.5, 0, 2],
      [3.5, 0, 4],
      [-2.5, 0, -2],
      [1.00005, 4, 1.0001],
      [0.00015, 4, 0.0001],
      [0.5000049, 4, 0.5],
      [12345.0625, 3, 12345.062],
      [0.1 + 0.2, 4, 0.3],
    ];
    for (const [x, d, want] of cases) expect(roundToDigits(x, d), `${x} ${d}`).toBe(want);
    // a tie whose scaled value is past 2^53: x = (2^53 - 1) / 32, x * 10^4 = 2,814,749,767,106,559,375 / 2. The
    // answer is 281474976710655.97 (x itself); dividing Number(even) by 10^4 rounded twice and gave ...655.94
    expect(roundToDigits((2 ** 53 - 1) / 32, 4)).toBe(281474976710655.97);
    expect(roundToDigits(-(2 ** 53 - 1) / 32, 4)).toBe(-281474976710655.97);
    expect(Object.is(roundToDigits(-0.5, 0), -0)).toBe(true);
    expect(Object.is(roundToDigits(-1e-9, 4), -0)).toBe(true);
    expect(roundToDigits(Number.NaN, 4)).toBeNaN();
    expect(roundToDigits(Number.POSITIVE_INFINITY, 4)).toBe(Number.POSITIVE_INFINITY);
    expect(() => roundToDigits(1, 23)).toThrow(RangeError);
  });

  it('rounds a big quotient once, to the nearest double with ties to even', () => {
    const two53 = 2n ** 53n;
    expect(trueDivide(two53 + 1n, 1n)).toBe(2 ** 53); // a tie: down to the even neighbour
    expect(trueDivide(two53 + 3n, 1n)).toBe(2 ** 53 + 4); // a tie: up to the even neighbour
    expect(trueDivide((two53 + 1n) * 4n + 1n, 4n)).toBe(2 ** 53 + 2); // past the tie: up
    expect(trueDivide(10n ** 400n, 3n * 10n ** 399n)).toBe(10 / 3);
    expect(trueDivide(1n, 3n)).toBe(1 / 3);
    expect(trueDivide(2n ** 1024n - 2n ** 971n, 1n)).toBe(Number.MAX_VALUE);
    expect(trueDivide(2n ** 1024n - 2n ** 970n - 1n, 1n)).toBe(Number.MAX_VALUE);
    expect(() => trueDivide(2n ** 1024n - 2n ** 970n, 1n)).toThrow(NumberOverflowError); // a tie, rounds up past it
    expect(trueDivide(1n, 2n ** 1074n)).toBe(Number.MIN_VALUE);
    expect(trueDivide(1n, 2n ** 1075n)).toBe(0); // a tie with zero, which is even
    expect(trueDivide(3n, 2n ** 1076n)).toBe(Number.MIN_VALUE); // 0.75 of the smallest: up
    expect(() => trueDivide(0n, 1n)).toThrow(RangeError);
  });

  it('prices the heaviest planned step', () => {
    const plain = estimateJob(6000, 4000, {});
    const effects = estimateJob(6000, 4000, { sharpen_amount: 100 });
    expect(plain.bytesPerPixel).toBe(8);
    expect(effects.bytesPerPixel).toBe(16);
    expect(estimateJob(6000, 4000, { vibrance: 5 }).bytesPerPixel).toBe(12);
    // the float32 planes of wavelet and TV denoise and of moire removal weigh more (cv: 21.7 to 31.7 B/px measured)
    for (const o of [
      { denoise_method: 'tv' },
      { denoise_method: 'wavelet' },
      { moire_removal: true },
    ])
      expect(estimateJob(6000, 4000, o).bytesPerPixel).toBe(40);
    expect(estimateJob(6000, 4000, { denoise_method: 'nlm' }).bytesPerPixel).toBe(16);
    // an AVIF encode holds far more than any step (libheif and aom)
    expect(estimateJob(6000, 4000, { output_format: 'avif' }).bytesPerPixel).toBe(36);
    expect(effects.peakBytes).toBeGreaterThan(plain.peakBytes);
    expect(estimateJob(6000, 4000, { target_width: 600 }).peakBytes).toBe(6000 * 4000 * 12);
  });

  it('refuses before decoding: a header past the limits, a planned size past them, a job past the budget (refused_before_decoding)', () => {
    const GiB = 1024 ** 3;
    expect(() => admit(10001, 5, {}, GiB)).toThrow(/refused before decoding/);
    try {
      admit(10001, 5, {}, GiB);
    } catch (e) {
      expect((e as ImageSafetyError).code).toBe('refused_before_decoding');
    }
    expect(() => admit(6000, 6000, { upscale_scale: 2 }, 100 * GiB)).toThrow(
      /Processing to 12000x12000 is refused/,
    );
    expect(() => admit(6000, 4000, { sharpen_amount: 50 }, 100 * 1024 * 1024)).toThrow(
      /needs about/,
    );
    expect(admit(600, 400, {}, 100 * 1024 * 1024).width).toBe(600);
    expect(admit(600, 400, {}, GiB).peakBytes).toBeGreaterThan(0);
  });

  it('plans the aspect crop before the resize, the circle, and the pad after the border', () => {
    expect(
      plannedSize(4000, 3000, { crop_mode: 'aspect_ratio', crop_aspect_ratio: '1:1' }),
    ).toEqual([3000, 3000]);
    expect(
      plannedSize(3000, 4000, {
        crop_mode: 'aspect_ratio',
        crop_aspect_ratio: '16:9',
        target_width: 1600,
      }),
    ).toEqual([1600, 900]);
    expect(
      plannedSize(4000, 3000, { crop_mode: 'aspect_ratio', crop_aspect_ratio: 'wide' }),
    ).toEqual([4000, 3000]);
    expect(plannedSize(400, 300, { circle_crop: true, border_width: 10 })).toEqual([320, 320]);
    expect(plannedSize(400, 300, { aspect_ratio_pad: '1:1' })).toEqual([400, 400]);
    expect(plannedSize(300, 400, { aspect_ratio_pad: '16:9' })).toEqual([711, 400]);
    expect(plannedSize(1600, 900, { aspect_ratio_pad: '16:9' })).toEqual([1600, 900]);
    expect(plannedSize(400, 300, { rotation_fixed: '90', target_width: '' })).toEqual([300, 400]);
  });

  it('needs the worker budget from the caller', () => {
    for (const bad of [0, -1, NaN, Infinity, undefined, '512', null]) {
      expect(() => admit(10, 10, {}, bad as number)).toThrow(TypeError);
    }
  });

  it('refuses NaN, Infinity and strings instead of passing every comparison', () => {
    for (const [w, h] of [
      [NaN, NaN],
      [NaN, 5],
      [5, NaN],
      [Infinity, 5],
      [5, -Infinity],
      [-1, 5],
      [0, 5],
    ]) {
      expect(() => validateImageDimensions(w!, h!), `${w}x${h}`).toThrow(ImageSafetyError);
    }
    expect(() => validateImageDimensions(NaN, NaN)).toThrow('Image dimensions must be positive.');
    expect(() => validateFileSize(NaN)).toThrow(/exceeds/);
    expect(() => checkOutputSize(NaN, 10, 'x')).toThrow(/is refused/);
  });

  it('refuses a job whose options give no size (a rotation of "abc", an infinite scale)', () => {
    const GiB = 1024 ** 3;
    for (const options of [
      { rotation_angle: 'abc' },
      { rotation_angle: Infinity },
      { target_width: 'wide' },
      { border_width: Infinity },
    ]) {
      expect(() => admit(600, 400, options, GiB), JSON.stringify(options)).toThrow(
        ImageSafetyError,
      );
    }
    try {
      admit(600, 400, { rotation_angle: 'abc' }, GiB);
    } catch (e) {
      expect((e as ImageSafetyError).code).toBe('invalid_options');
    }
  });
});
