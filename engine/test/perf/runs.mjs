// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What run.mjs measures. A module adds its own with a file of this shape, `test/perf/runs.mjs` in its folder:
//   bundle    the code its runs use, as `export` lines (paths from `engine/`): what they are given as `lib`
//   runs      name -> ({ lib, photo, copy }) => the function that is timed. What comes before it (a copy of the photo) isn't
//             measured; it may return a note to print
//   seconds   name -> the most a run may take
import sharp from 'sharp';

export const bundle = ["export * from './packages/scoring/src/index.ts';"];

/** The two deblur methods at their defaults (sigma 2; Richardson-Lucy 10 iterations), in 512 px tiles. */
const deconvolution =
  (method) =>
  ({ lib, copy }) => {
    const work = copy();
    return () => void lib.deconvolutionSharpen(work, { sigma: 2, method, iterations: 10 });
  };

export const runs = {
  /** The AI-detection score of a JPEG: the decode, ten tests, eight re-encodes for the double-compression test. */
  async score_jpeg({ lib, photo }) {
    const { width, height, data } = photo;
    const jpeg = await sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), {
      raw: { width, height, channels: 3 },
    })
      .jpeg({ quality: 85 })
      .toBuffer();
    return async () => {
      const { score } = await lib.computeHeuristicScore(new Uint8Array(jpeg), {
        codec: lib.sharpCodec,
      });
      return `score ${score} of a ${(jpeg.length / 1e6).toFixed(1)} MB file`;
    };
  },
  deconvolution_wiener: deconvolution('wiener'),
  deconvolution_rl: deconvolution('rl'),
  /** SSIM, PSNR, the two wavelet noise estimates and low contrast, of the photo against a copy moved by a few levels: both
   *  exist before the baseline, as they do in the pipeline. */
  quality_validation({ lib, photo }) {
    const processed = { ...photo, data: photo.data.map((v, i) => Math.min(255, v + (i % 7))) };
    return () => `ssim ${lib.validateQuality(photo, processed).ssim}`;
  },
};
