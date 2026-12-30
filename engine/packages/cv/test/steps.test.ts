// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The steps' edges: what they refuse, what they leave alone, what a cancelled job stops, and the differences from
// the reference output that accepted.json lists (A-C03). The pixels themselves are the goldens' and the kit's.
import { describe, expect, it } from 'vitest';
import {
  StepError,
  composePipeline,
  decode,
  makeRaster,
  registerStep,
  runPipeline,
  unregisterStep,
  type Raster,
} from '@imageprep/pixels';
import {
  CV_STEPS,
  CvRng,
  MAX_BINARIZE_BLOCK,
  fixed32,
  gaussianDenoise,
  sampleLinear,
  strengthOf,
  autoTrim,
  binarize,
  bilateralDenoise,
  contentDewarp,
  correctDistortion,
  denoise,
  deskew,
  dehaze,
  descreen,
  despeckle,
  dustScratchRemoval,
  gaussianKernelFixed,
  invertNegative,
  largestIndices,
  medianBlur,
  moireRemoval,
  nlmDenoise,
  polyfit,
  rectFilter,
  registerCvSteps,
  removeColorCast,
  restoreFaded,
  sauvola,
  skewAngle,
  tvDenoise,
  waveletDenoise,
  haarMaxLevel,
  denoiseTvPlane,
  houghLinesP,
} from '../src/index.js';
import { context, fixtureBytes, kit, pattern } from './helpers.js';

const load = async (rel: string): Promise<Raster> =>
  (await decode(fixtureBytes(rel), 'srgb')).raster;
const solid = (w: number, h: number, v: number, channels: 3 | 4 = 3): Raster =>
  makeRaster(w, h, channels, 'srgb', new Uint8Array(w * h * channels).fill(v));
const aborted = (): AbortSignal => {
  const c = new AbortController();
  c.abort();
  return c.signal;
};

describe('registration', () => {
  it('gives a body to every external step composePipeline names, and no more', async () => {
    const names = Object.keys(CV_STEPS).sort();
    expect(names).toEqual(
      [
        'auto_trim',
        'binarize',
        'content_dewarp',
        'dehaze',
        'denoise',
        'deskew',
        'descreen',
        'despeckle',
        'dust_scratch_removal',
        'face_aware_crop',
        'invert_negative',
        'lens_ca_removal',
        'lens_distortion_correction',
        'lens_vignette_correction',
        'moire_removal',
        'purple_fringe_removal',
        'remove_color_cast',
        'restore_faded',
      ].sort(),
    );
    const registered: string[] = [];
    registerCvSteps((n, impl) => {
      registered.push(n);
      registerStep(n, impl);
    });
    try {
      expect(registered.sort()).toEqual(names);
      // one pipeline with every cv option on runs to the end on a small image
      const options = {
        deskew: true,
        denoise_method: 'median',
        dehaze: true,
        lens_ca_removal: true,
        lens_vignette_correction: true,
        lens_distortion_correction: true,
        lens_distortion_k1: -0.1,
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
        content_dewarp: true,
      };
      const steps = composePipeline(options).slice(0, -1);
      const out = await runPipeline(pattern(64, 48, 4), steps, context());
      expect(out.history.map((h) => h.operation)).toEqual(steps.map((s) => s.name));
      expect(out.raster.channels).toBe(4);
    } finally {
      for (const n of names) unregisterStep(n);
    }
  });
});

describe('colour-only steps take RGB', () => {
  it('refuse an alpha channel (the pipeline sets it aside) and a raster that is not 8-bit', () => {
    const rgba = solid(8, 8, 100, 4);
    for (const fn of [
      () => despeckle(rgba),
      () => denoise(rgba, 'gaussian', 50),
      () => invertNegative(rgba),
      () => binarize(rgba),
    ])
      expect(fn).toThrow(/colour-only/);
    const wide: Raster = { ...solid(4, 4, 0), depth: 16, data: new Uint16Array(48) };
    expect(() => despeckle(wide)).toThrow(/8-bit/);
  });
});

describe('denoise', () => {
  it('takes an unknown method as bilateral, at every strength', async () => {
    const img = await load('cv/noisy.png');
    const small = makeRaster(40, 30, 3, 'srgb', (img.data as Uint8Array).slice(0, 40 * 30 * 3));
    for (const s of [0, 5, 100]) {
      expect((await denoise(small, 'fancy', s)).data).toEqual(bilateralDenoise(small, s).data);
      expect((await denoise(small, undefined, s)).data).toEqual(bilateralDenoise(small, s).data);
    }
  });

  it('wavelet and TV work on sizes the transform does not halve, and a flat image stays flat', () => {
    for (const [w, h] of [
      [13, 7],
      [1, 1],
      [2, 33],
    ] as const) {
      const flat = solid(w, h, 90);
      expect(
        Array.from(waveletDenoise(flat, 40).data as Uint8Array).every((v) => v >= 89 && v <= 90),
      ).toBe(true);
      expect(
        Array.from(tvDenoise(flat, 40).data as Uint8Array).every((v) => v >= 89 && v <= 90),
      ).toBe(true);
    }
    expect(haarMaxLevel(13, 7)).toBe(2);
    // a constant plane makes no progress after the first pass: the loop ends on its tolerance
    const plane = new Float32Array(50).fill(0.5);
    expect(Array.from(denoiseTvPlane(plane, 5, 10, 0.1))).toEqual(Array.from(plane));
  });

  it('stops for a cancelled job', async () => {
    const img = makeRaster(64, 64, 3, 'srgb', (pattern(64, 64).data as Uint8Array).slice());
    const signal = aborted();
    await expect(nlmDenoise(img, 50, { signal })).rejects.toThrow(/cancelled/);
    expect(() => tvDenoise(img, 50, signal)).toThrow(/cancelled/);
    expect(() => waveletDenoise(img, 50, signal)).toThrow(/cancelled/);
    expect(() => bilateralDenoise(img, 50, signal)).toThrow(/cancelled/);
    expect(() => moireRemoval(img, 50, signal)).toThrow(/cancelled/);
    expect(() => dehaze(img, 50, signal)).toThrow(/cancelled/);
    expect(() => contentDewarp(img, 50, signal)).not.toThrow(); // under 100 px: nothing to do
    const doc = await load('cv/doc_skewed.png');
    expect(() => deskew(doc, signal)).toThrow(/cancelled/);
    expect(() => contentDewarp(solid(200, 200, 255), 50, signal)).not.toThrow();
  });
});

describe('scan steps', () => {
  it('auto trim keeps an image that is all border, and trims by the fuzz', () => {
    const flat = solid(30, 20, 255);
    expect(autoTrim(flat, 10)).toBe(flat);
    const img = solid(30, 20, 255);
    const d = img.data as Uint8Array;
    for (let y = 5; y < 12; y++)
      for (let x = 8; x < 20; x++) d.fill(150, (y * 30 + x) * 3, (y * 30 + x) * 3 + 3);
    const t = autoTrim(img, 10);
    expect([t.width, t.height]).toEqual([12, 7]);
    // a fuzz past the contrast (distance 182 of 255 x 3 channels) sees no content
    expect(autoTrim(img, 90)).toBe(img);
  });

  it('binarize refuses an unknown method with its message, and an even Sauvola window', () => {
    const img = solid(20, 20, 128);
    expect(() => binarize(img, 'bernsen')).toThrow(
      new StepError("Unknown binarization method: bernsen. Use 'otsu', 'adaptive', or 'sauvola'."),
    );
    expect(() => binarize(img, 'sauvola', 12)).toThrow(/must not be even/);
    // adaptive: an even block grows by one, and one under 3 is 3
    expect(binarize(img, 'adaptive', 12).data).toEqual(binarize(img, 'adaptive', 13).data);
    expect(binarize(img, 'adaptive', 1).data).toEqual(binarize(img, 'adaptive', 3).data);
  });

  it('A-C04: a block size over 999 is refused by the adaptive and Sauvola methods, not by Otsu', () => {
    const img = solid(20, 20, 128);
    for (const method of ['adaptive', 'sauvola'])
      expect(() => binarize(img, method, 1000)).toThrow(
        new StepError('binarize_block_size is limited to 999.'),
      );
    expect(() => binarize(img, 'otsu', 100000)).not.toThrow();
    expect(() => binarize(img, 'adaptive', 999)).not.toThrow();
    expect(MAX_BINARIZE_BLOCK).toBe(999);
    // and a cancelled job stops inside them
    expect(() => binarize(solid(64, 64, 9), 'adaptive', 99, aborted())).toThrow(/cancelled/);
    expect(() => binarize(solid(64, 64, 9), 'sauvola', 99, aborted())).toThrow(/cancelled/);
  });

  it('binarize refuses a fractional block size for adaptive and Sauvola', () => {
    const img = solid(20, 20, 128);
    for (const method of ['adaptive', 'sauvola'])
      expect(() => binarize(img, method, 4.5)).toThrow(/whole number/);
    expect(() => binarize(img, 'otsu', 4.5)).not.toThrow();
  });

  it('A-C06: a strength outside 0 to 100 is taken as the nearest end, so no value makes a huge kernel', () => {
    const img = makeRaster(24, 24, 3, 'srgb', (pattern(24, 24).data as Uint8Array).slice());
    expect(strengthOf(-5)).toBe(0);
    expect(strengthOf(1e12)).toBe(100);
    expect(strengthOf(37)).toBe(37);
    expect(gaussianDenoise(img, 1e12).data).toEqual(gaussianDenoise(img, 100).data);
    expect(descreen(img, 1e12).data).toEqual(descreen(img, 100).data);
    expect(gaussianDenoise(img, -1e9).data).toEqual(gaussianDenoise(img, 0).data);
    // the registered body clamps every strength option
    const body = CV_STEPS['despeckle']!;
    expect(body(img, context(), { strength: 1e12 })).toEqual(
      body(img, context(), { strength: 100 }),
    );
  });

  it('a huge distortion coefficient reads outside the image, never a wrapped position', () => {
    const img = solid(30, 30, 200);
    const out = correctDistortion(img, 1e9, 1e9).data as Uint8Array;
    expect(Array.from(out).every((v) => v === 0 || v === 200)).toBe(true);
    expect(fixed32(1e30)).toBe(2 ** 30);
    expect(fixed32(-1e30)).toBe(-(2 ** 30));
    expect(fixed32(Number.NaN)).toBe(-(2 ** 30));
    expect(fixed32(1.5)).toBe(48);
    const edge = new Uint8Array(4).fill(9);
    expect(sampleLinear(edge, 2, 2, fixed32(1e30), fixed32(0), 'constant')).toBe(0);
  });

  it('Sauvola reads a window wider than the image by reflecting again', () => {
    const g = Uint8Array.from({ length: 12 }, (_, i) => i * 20);
    const out = sauvola(g, 4, 3, 15);
    expect(out).toHaveLength(12);
    expect(sauvola(new Uint8Array([7]), 1, 1, 3)).toEqual(new Uint8Array([255])); // 7 > 7 x (1 - 0.2)
  });

  it('the colour cast leaves an unknown target and a black image as they were, and warm and cool are fixed gains', () => {
    const img = pattern(16, 16);
    expect(removeColorCast(img, 'sepia').data).toEqual(img.data);
    const black = solid(4, 4, 0);
    expect(removeColorCast(black, 'auto').data).toEqual(black.data);
    const warm = removeColorCast(solid(2, 2, 100), 'warm').data as Uint8Array;
    expect(Array.from(warm.subarray(0, 3))).toEqual([104, 100, 85]); // float32: 100 x 1.05 is 104.99999
  });

  it('restore_faded does only what its strength asks', () => {
    const img = pattern(40, 40);
    const low = restoreFaded(img, 5).data as Uint8Array; // autocontrast only
    const mid = restoreFaded(img, 15).data as Uint8Array; // + colour
    const high = restoreFaded(img, 60).data as Uint8Array; // + CLAHE
    expect(mid).not.toEqual(low);
    expect(high).not.toEqual(mid);
  });

  it('dust removal raises an even kernel to odd, and keeps what is within the threshold', () => {
    const img = pattern(20, 20);
    expect(dustScratchRemoval(img, 3.5, 20).data).toEqual(dustScratchRemoval(img, 3, 20).data);
    expect(dustScratchRemoval(img, 3, 255).data).toEqual(img.data);
  });

  it('descreen and despeckle keep the size', () => {
    const img = pattern(20, 20);
    expect(descreen(img, 0).data).toHaveLength(1200);
    expect(despeckle(img, 0).width).toBe(20);
  });
});

describe('dewarp and deskew leave an image alone when there is nothing to do', () => {
  it('dewarp: under 100 px, under 4 strips, no edges', () => {
    for (const img of [
      solid(99, 300, 200),
      solid(300, 99, 200),
      solid(180, 300, 200),
      solid(300, 300, 200),
    ])
      expect(contentDewarp(img, 50)).toBe(img);
  });

  it('deskew: a photo with no line, the tilt OpenCV finds in one, a tilt over the limit', async () => {
    const photo = await load('cv/faded.png');
    expect(deskew(photo)).toBe(photo);
    expect(skewAngle(photo)).toBeNull();
    // the median OpenCV's Canny and HoughLinesP give on the same picture
    expect(skewAngle(await load('cv/hazy.png'))).toBeCloseTo(
      kit['skew_angle_hazy.png'] as number,
      9,
    );
    const doc = await load('cv/doc_skewed.png');
    const angle = skewAngle(doc)!;
    expect(Math.abs(angle)).toBeGreaterThan(3);
    expect(Math.abs(angle)).toBeLessThan(4);
    expect(skewAngle(doc, 2)).toBeNull();
    const turned = deskew(doc);
    expect(turned.width).toBeGreaterThan(doc.width);
  });

  it('lens distortion with both coefficients zero returns the image itself', () => {
    const img = pattern(10, 10);
    expect(correctDistortion(img, 0, 0)).toBe(img);
    // a strong barrel pulls from outside the image: black corners
    const out = correctDistortion(solid(40, 40, 200), 0.9, 0).data as Uint8Array;
    expect(out[0]).toBe(0);
    expect(out[(20 * 40 + 20) * 3]).toBe(200);
  });
});

describe('the numeric kit', () => {
  it('A-C03: the atmospheric light takes the highest indices among tied dark-channel values', () => {
    const plane = Uint8Array.from([5, 9, 9, 3, 9, 7, 9, 1]);
    // the four brightest are four of the 9s: the tie leaves the choice open, the engine takes the last ones
    expect(Array.from(largestIndices(plane, 4))).toEqual([6, 4, 2, 1]);
    expect(Array.from(largestIndices(plane, 5))).toEqual([6, 5, 4, 2, 1]);
    expect(Array.from(largestIndices(plane, 1))).toEqual([6]);
  });

  it('rectFilter equals a brute-force min and max for odd windows and a border that never wins', () => {
    const w = 11;
    const h = 7;
    const src = Uint8Array.from({ length: w * h }, (_, i) => (i * 37 + (i % 5) * 11) % 251);
    for (const [kw, kh] of [
      [1, 1],
      [3, 5],
      [7, 3],
      [21, 21],
    ] as const) {
      for (const max of [false, true]) {
        const out = rectFilter(src, w, h, kw, kh, max);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            let v = max ? -1 : 999;
            for (let j = -(kh >> 1); j <= kh >> 1; j++)
              for (let i = -(kw >> 1); i <= kw >> 1; i++) {
                const yy = y + j;
                const xx = x + i;
                if (yy < 0 || yy >= h || xx < 0 || xx >= w) continue;
                const s = src[yy * w + xx]!;
                v = max ? Math.max(v, s) : Math.min(v, s);
              }
            expect(out[y * w + x]).toBe(v);
          }
        }
      }
    }
  });

  it('medianBlur on a plane smaller than its window replicates the border', () => {
    const src = Uint8Array.from([10, 200, 30, 40, 50, 60]);
    const out = medianBlur(src, 3, 2, 5);
    expect(out).toHaveLength(6);
    expect(Math.min(...out)).toBeGreaterThanOrEqual(10);
    expect(Math.max(...out)).toBeLessThanOrEqual(200);
  });

  it('the fixed-point Gaussian kernel always sums to 256', () => {
    for (const [n, s] of [
      [3, 0.5],
      [7, 1.4],
      [35, 5.5],
      [5, 0],
    ] as const)
      expect(Array.from(gaussianKernelFixed(n, s)).reduce((a, b) => a + b, 0)).toBe(256);
  });

  it('polyfit finds a parabola and refuses a degenerate fit', () => {
    const f = polyfit([0, 1, 2, 3, 4], [1, 2, 5, 10, 17], 2)!;
    expect(f(5)).toBeCloseTo(26, 6);
    expect(polyfit([3, 3, 3, 3], [1, 2, 3, 4], 2)).toBeNull();
  });

  it('cv::RNG: uniform(a, a) is a, and the stream is deterministic', () => {
    const a = new CvRng();
    const b = new CvRng();
    expect(a.uniform(4, 4)).toBe(4);
    const first = [a.next(), a.next(), a.next()];
    b.uniform(4, 4);
    expect([b.next(), b.next(), b.next()]).toEqual(first);
    // OpenCV: RNG((uint64)-1).next() is (0xFFFFFFFF * 4164903690 + 0xFFFFFFFF) mod 2^32
    expect(new CvRng().next()).toBe(
      Number((0xffffffffn * 4164903690n + 0xffffffffn) & 0xffffffffn),
    );
  });

  it('Hough finds nothing in an empty edge map and stops at a given number of lines', () => {
    expect(
      houghLinesP(new Uint8Array(100 * 100), 100, 100, {
        rho: 1,
        theta: Math.PI / 180,
        threshold: 10,
        minLineLength: 20,
        maxLineGap: 3,
      }),
    ).toEqual([]);
    const edges = new Uint8Array(200 * 100);
    for (const y of [20, 60]) edges.fill(255, y * 200 + 10, y * 200 + 190);
    const opts = { rho: 1, theta: Math.PI / 180, threshold: 50, minLineLength: 100, maxLineGap: 5 };
    expect(houghLinesP(edges, 200, 100, opts)).toHaveLength(2);
    expect(houghLinesP(edges, 200, 100, { ...opts, linesMax: 1 })).toHaveLength(1);
  });
});
