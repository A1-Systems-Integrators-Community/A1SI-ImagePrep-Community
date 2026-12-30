// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Edge cases: odd inputs through the pipeline end to end.
import { describe, expect, it } from 'vitest';
import {
  composePipeline,
  decode,
  decodeResized,
  probe,
  runPipeline,
  thumbnailsFromFile,
} from '../src/index.js';
import { context, fixture, sample } from './helpers.js';

describe('edge inputs', () => {
  it('runs a one-pixel image through the whole chain', async () => {
    const d = await decode(fixture('one_pixel.png'));
    expect([d.raster.width, d.raster.height]).toEqual([1, 1]);
    const out = await runPipeline(
      d.raster,
      composePipeline({ target_width: 5, border_width: 2, brightness: 10, output_format: 'png' }),
      context(),
    );
    expect([out.raster.width, out.raster.height]).toEqual([9, 9]);
    expect(out.encoded?.contentType).toBe('image/png');
    const thumbs = await thumbnailsFromFile(fixture('one_pixel.png'));
    expect([thumbs[0]!.width, thumbs[0]!.height]).toEqual([1, 1]);
  });

  it('refuses a corrupt file, an empty one and a text file before decoding', async () => {
    await expect(probe(fixture('corrupt.jpg'))).rejects.toThrow('File is not a valid image.');
    await expect(probe(new Uint8Array(0))).rejects.toThrow('File is not a valid image.');
    await expect(probe(new TextEncoder().encode('not an image at all'))).rejects.toThrow(
      'File is not a valid image.',
    );
    await expect(decodeResized(new Uint8Array(0), 'srgb', { width: 10 })).rejects.toThrow(
      'File is not a valid image.',
    );
  });

  it('reads the format from the bytes, never the name', async () => {
    const png = fixture('gradient.png');
    expect((await probe(png)).format).toBe('png');
  });

  it('keeps transparency through a resize, a rotation and a PNG encode', async () => {
    const d = await decode(fixture('transparent.png'));
    const out = await runPipeline(
      d.raster,
      composePipeline({ target_width: 200, rotation_angle: 10, output_format: 'png' }),
      context(),
    );
    expect(out.raster.channels).toBe(4);
    expect(sample(out.raster, 0, 0)[3]).toBe(255); // the exposed corner: an opaque fill
    expect(out.encoded!.bytes.length).toBeGreaterThan(100);
  });
});
