// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The circle crop: the step and its place in the pipeline. No memory bound is asserted here (the engine's memory is
// the admission estimate and the 50 MP gate).
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { circleCrop, composePipeline, makeRaster, type Raster } from '../src/index.js';
import { context, createSeededBytes, encodePng, sample } from './helpers.js';

const noise = (width: number, height: number, channels: 3 | 4 = 3): Raster =>
  makeRaster(width, height, channels, 'srgb', createSeededBytes(width * height * channels));

const alphaOf = (r: Raster) => {
  const data = r.data as Uint8Array;
  return (x: number, y: number) => data[(y * r.width + x) * 4 + 3]!;
};

describe('circle crop', () => {
  it('keeps the centred square with a transparent outside', () => {
    const source = noise(300, 200);
    const out = circleCrop(source);
    expect([out.width, out.height, out.channels]).toEqual([200, 200, 4]);
    const alpha = alphaOf(out);
    expect([alpha(0, 0), alpha(199, 0), alpha(0, 199), alpha(199, 199)]).toEqual([0, 0, 0, 0]);
    // opaque in the middle and where it reaches the sides
    expect([alpha(100, 100), alpha(0, 100), alpha(100, 0)]).toEqual([255, 255, 255]);
    // the anti-aliased edge, on the diagonal
    expect(alpha(29, 29)).toBeGreaterThan(0);
    expect(alpha(29, 29)).toBeLessThan(255);
    let wrong = 0;
    for (let y = 0; y < 200; y++) {
      for (let x = 0; x < 200; x++) {
        const a = alpha(x, y);
        if (a !== alpha(y, x) || a !== alpha(199 - x, 199 - y)) wrong++;
        // inside the circle the colours are the centred square's
        if (a > 0) {
          const [r, g, b] = sample(out, x, y);
          const [sr, sg, sb] = sample(source, x + 50, y);
          if (r !== sr || g !== sg || b !== sb) wrong++;
        }
      }
    }
    expect(wrong).toBe(0);
  });

  it('clears the cut-away colour (a PNG keeps none of the pixels outside the circle)', async () => {
    const png = await encodePng(circleCrop(noise(120, 90)));
    const { data } = await sharp(Buffer.from(png)).raw().toBuffer({ resolveWithObject: true });
    let outside = 0;
    let coloured = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] !== 0) continue;
      outside++;
      if (data[i] || data[i + 1] || data[i + 2]) coloured++;
    }
    expect(outside).toBeGreaterThan(0);
    expect(coloured).toBe(0);
    const centre = (45 * 90 + 45) * 4;
    expect(data.subarray(centre, centre + 3).some((v) => v > 0)).toBe(true);
  });

  it('keeps an existing alpha inside', () => {
    const source = noise(120, 120, 4);
    const out = circleCrop(source);
    const [alpha, before] = [alphaOf(out), alphaOf(source)];
    expect(alpha(60, 60)).toBe(before(60, 60));
    let raised = 0;
    for (let y = 0; y < 120; y++) {
      for (let x = 0; x < 120; x++) if (alpha(x, y) > before(x, y)) raised++;
    }
    expect(raised).toBe(0);
    expect(alpha(0, 0)).toBe(0);
  });

  it('fills the outside with a background for JPEG', () => {
    const source = noise(100, 160);
    const out = circleCrop(source, [16, 32, 48]);
    expect([out.width, out.height, out.channels]).toEqual([100, 100, 3]);
    expect(sample(out, 0, 0)).toEqual([16, 32, 48]);
    expect(sample(out, 50, 50)).toEqual(sample(source, 50, 80));
  });

  it.each([
    [{ output_format: 'png' }, 4, [0, 0, 0, 0]],
    [{ output_format: 'jpeg' }, 3, [255, 255, 255]],
    [{ output_format: 'jpeg', circle_crop_background: '#102030' }, 3, [16, 32, 48]],
  ] as const)('runs as a pipeline step %j', async (options, channels, corner) => {
    const steps = composePipeline({ circle_crop: true, ...options }).filter(
      (s) => s.name !== 'format_conversion',
    );
    expect(steps.map((s) => s.name)).toEqual(['circle_crop']);
    const out = (await steps[0]!.run(noise(80, 60), context())) as Raster;
    expect(out.channels).toBe(channels);
    expect(sample(out, 0, 0)).toEqual(corner);
  });

  it('runs after the resize and before the border', () => {
    const names = composePipeline({ target_width: 50, circle_crop: true, border_width: 2 }).map(
      (s) => s.name,
    );
    expect(names.indexOf('resize')).toBeGreaterThanOrEqual(0);
    expect(names.indexOf('resize')).toBeLessThan(names.indexOf('circle_crop'));
    expect(names.indexOf('circle_crop')).toBeLessThan(names.indexOf('border'));
  });
});
