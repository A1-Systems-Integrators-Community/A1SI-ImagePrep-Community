// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Each hand-ported OpenCV / scikit-image call against the reference output for the same input (kit.json and kit/*.png,
// frozen data made with OpenCV 5.1 and scikit-image 0.26). The input is BGR, OpenCV's channel order.
import { describe, expect, it } from 'vitest';
import { canny, clahe } from '@imageprep/scoring';
import { decode, hsv8ToRgb, lab8ToRgb, rgbToHsv8, rgbToLab8 } from '@imageprep/pixels';
import {
  adaptiveGaussian,
  bilateral8,
  dilateSquare,
  fastNlMeans,
  fastNlMeansColored,
  gaussianBlur8,
  houghLinesP,
  medianBlur,
  openCross,
  remapImage,
  sauvola,
  thresholdOtsu,
  undistort,
} from '../src/index.js';
import { diff, fixtureBytes, kit, kitImage, swapRB } from './helpers.js';

const input = kitImage('input_bgr.png');
const { width: W, height: H } = input;
const N = W * H;
const gray = kitImage('gray.png').data;

function planes(data: Uint8Array, cn: number): Uint8Array[] {
  return Array.from({ length: cn }, (_, c) => {
    const p = new Uint8Array(data.length / cn);
    for (let i = 0; i < p.length; i++) p[i] = data[i * cn + c]!;
    return p;
  });
}
function join(ps: Uint8Array[]): Uint8Array {
  const cn = ps.length;
  const out = new Uint8Array(ps[0]!.length * cn);
  ps.forEach((p, c) => p.forEach((v, i) => (out[i * cn + c] = v)));
  return out;
}
const perPlane = (fn: (p: Uint8Array) => Uint8Array) => join(planes(input.data, 3).map(fn));

describe('the OpenCV ports equal OpenCV', () => {
  for (const k of [3, 5, 7, 9, 21]) {
    it(`medianBlur ${k} is exact`, () => {
      const out = perPlane((p) => medianBlur(p, W, H, k));
      expect(diff(out, kitImage(`median_${k}.png`).data).count).toBe(0);
    });
  }

  it('GaussianBlur on uint8 is exact (fixed point)', () => {
    for (const [s, name] of [
      [2, 'gauss_8u_s2'],
      [0.7, 'gauss_8u_s07'],
    ] as const) {
      const out = perPlane((p) => gaussianBlur8(p, W, H, s));
      expect(diff(out, kitImage(`${name}.png`).data)).toEqual({ count: 0, max: 0 });
    }
  });

  it('bilateralFilter on 8-bit color is within a level', () => {
    for (const [d, s, name] of [
      [9, 75, 'bilateral_9_75'],
      [5, 10, 'bilateral_5_10'],
    ] as const) {
      const out = bilateral8(input.data, W, H, d, s, s);
      const r = diff(out, kitImage(`${name}.png`).data);
      expect(r.max).toBeLessThanOrEqual(1);
      expect(r.count).toBeLessThan(N * 3 * 0.01);
    }
  });

  it('fastNlMeansDenoising of a gray plane is exact', () => {
    const out = fastNlMeans(gray, W, H, 1, 12);
    expect(diff(out, kitImage('nlm_gray_h12.png').data)).toEqual({ count: 0, max: 0 });
  });

  it('LBGR2Lab is exact and Lab2LBGR within a level or two', () => {
    const lab = kitImage('lbgr2lab.png').data;
    const rgbIn = swapRB(input.data);
    const ours = new Uint8Array(N * 3);
    for (let i = 0; i < N; i++)
      rgbToLab8(rgbIn[i * 3]!, rgbIn[i * 3 + 1]!, rgbIn[i * 3 + 2]!, ours, i * 3, true);
    expect(diff(ours, lab).count).toBe(0);
    const back = new Uint8Array(N * 3);
    for (let i = 0; i < N; i++)
      lab8ToRgb(lab[i * 3]!, lab[i * 3 + 1]!, lab[i * 3 + 2]!, back, i * 3, true);
    const r = diff(swapRB(back), kitImage('lab2lbgr.png').data);
    expect(r.max).toBeLessThanOrEqual(1);
  });

  it('fastNlMeansDenoisingColored is within a level (the L and ab planes are exact; Lab2LBGR is not)', async () => {
    // OpenCV turns 8-bit Lab back with an integer path; ours is the float formula, a level off on about half the
    // samples (the LBGR2Lab and the two NLM passes are exact: the tests above)
    const out = swapRB(await fastNlMeansColored(swapRB(input.data), W, H, 10, 10));
    const r = diff(out, kitImage('nlm_colored_h10.png').data);
    expect(r.max).toBeLessThanOrEqual(1);
  });

  it('CLAHE equals OpenCV, including sizes the 8 x 8 grid does not divide (both sides are padded)', () => {
    for (const [tag, rows, cols] of [
      ['96x128', 96, 128],
      ['93x128', 93, 128],
      ['96x125', 96, 125],
    ] as const) {
      const part = new Uint8Array(rows * cols);
      for (let y = 0; y < rows; y++) part.set(gray.subarray(y * W, y * W + cols), y * cols);
      const out = clahe(part, cols, rows, 3.1, 8);
      const r = diff(out, kitImage(`clahe_${tag}.png`).data);
      // OpenCV interpolates in float32; the port in float64: a level on a handful of samples
      expect(r.max, tag).toBeLessThanOrEqual(1);
      expect(r.count, tag).toBeLessThan(rows * cols * 0.01);
    }
  });

  it('Otsu finds the same level and image', () => {
    const { level, binary } = thresholdOtsu(gray);
    expect(level).toBe(kit['otsu_threshold']);
    expect(diff(binary, kitImage('otsu.png').data).count).toBe(0);
  });

  it('adaptiveThreshold (Gaussian, 11, C 2) is exact', () => {
    const out = adaptiveGaussian(gray, W, H, 11, 2);
    expect(diff(out, kitImage('adaptive_11.png').data).count).toBe(0);
  });

  it('threshold_sauvola is exact', () => {
    const out = sauvola(gray, W, H, 15);
    expect(diff(out, kitImage('sauvola_15.png').data).count).toBe(0);
    expect(() => sauvola(gray, W, H, 12)).toThrow(/must not be even.*Got \(12, 12\)/);
  });

  it('MORPH_OPEN with the 3 x 3 ellipse is exact', () => {
    const out = perPlane((p) => openCross(p, W, H));
    expect(diff(out, kitImage('open_ellipse3.png').data).count).toBe(0);
  });

  it('Canny, and Canny then dilate(None, iterations=3), are exact', () => {
    const edges = canny(gray, W, H, 50, 150);
    expect(diff(edges, kitImage('canny.png').data).count).toBe(0);
    const out = dilateSquare(edges, W, H, 3);
    expect(diff(out, kitImage('dilate3_x3.png').data).count).toBe(0);
  });

  it('A-P07: BGR2HSV is exact but for saturation, one level off on a few pixels; HSV2BGR is exact', () => {
    const hsv = kitImage('hsv.png').data;
    const ours = new Uint8Array(N * 3);
    for (let i = 0; i < N; i++)
      rgbToHsv8(input.data[i * 3 + 2]!, input.data[i * 3 + 1]!, input.data[i * 3]!, ours, i * 3);
    const plane = (d: Uint8Array, c: number) => d.filter((_, i) => i % 3 === c);
    expect(diff(plane(ours, 0), plane(hsv, 0)).count, 'hue').toBe(0);
    expect(diff(plane(ours, 2), plane(hsv, 2)).count, 'value').toBe(0);
    // where saturation differs, ours is the higher by one, on colors whose largest channel is 14 or 18
    const off: { by: number; value: number }[] = [];
    for (let i = 0; i < N; i++) {
      const by = ours[i * 3 + 1]! - hsv[i * 3 + 1]!;
      if (by !== 0) off.push({ by, value: hsv[i * 3 + 2]! });
    }
    expect(off).toHaveLength(9);
    expect(off.filter((o) => o.by !== 1 || ![14, 18].includes(o.value))).toEqual([]);
    const back = new Uint8Array(N * 3);
    for (let i = 0; i < N; i++)
      hsv8ToRgb(hsv[i * 3]!, hsv[i * 3 + 1]!, hsv[i * 3 + 2]!, back, i * 3);
    expect(diff(swapRB(back), kitImage('hsv2bgr.png').data).count).toBe(0);
  });

  it('undistort is within a level', () => {
    const out = undistort(input.data, W, H, 3, 128, 64, 48, -0.3, 0.1);
    const r = diff(out, kitImage('undistort.png').data);
    expect(r.max).toBeLessThanOrEqual(1);
  });

  it('remap Lanczos4 and linear with a replicated border are exact', () => {
    const coord = (x: number, y: number, out: Float64Array) => {
      out[0] = x;
      out[1] = Math.fround(y + Math.fround(3.3 * Math.sin(x / 9.0)));
    };
    const lan = remapImage(input.data, W, H, 3, coord, 'lanczos4', 'replicate');
    expect(diff(lan, kitImage('remap_lanczos4.png').data).count).toBe(0);
    // OpenCV 5 interpolates float maps at the exact position: the 1/32-pixel table of OpenCV 4 is 4 levels off here
    const lin = remapImage(gray, W, H, 1, coord, 'linear', 'replicate');
    expect(diff(lin, kitImage('remap_linear_replicate.png').data).count).toBe(0);
    const fixed = remapImage(gray, W, H, 1, coord, 'linear-fixed', 'replicate');
    expect(diff(fixed, kitImage('remap_linear_replicate.png').data).max).toBe(4);
  });

  it('HoughLinesP finds the same segments', async () => {
    for (const name of ['doc_skewed.png', 'doc_skewed_rgba.png', 'doc_flat.png']) {
      const { raster } = await decode(fixtureBytes(`cv/${name}`), 'srgb');
      const px = raster.data as Uint8Array;
      const c = raster.channels;
      const g = new Uint8Array(raster.width * raster.height);
      for (let i = 0; i < g.length; i++)
        g[i] = (px[i * c + 2]! * 1868 + px[i * c + 1]! * 9617 + px[i * c]! * 4899 + 8192) >> 14;
      const edges = canny(g, raster.width, raster.height, 50, 150);
      const lines = houghLinesP(edges, raster.width, raster.height, {
        rho: 1,
        theta: Math.PI / 180,
        threshold: 80,
        minLineLength: 100,
        maxLineGap: 10,
      });
      expect(lines, name).toEqual(kit[`hough_${name}`]);
    }
  });
});
