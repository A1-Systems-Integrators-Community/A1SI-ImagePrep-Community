// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Oracles built with sharp: the picture a job's output should be, made independently of the engine's pipeline code, and
// the comparisons that say how close an output is. A pure geometric job on a lossless source must match exactly.
import sharp, { type Sharp } from 'sharp';
import { loadRgb, loadRgbAt, psnr, ssim, type Rgb } from './metrics';

const OPEN = { failOn: 'none' as const, limitInputPixels: false };

type Op = (p: Sharp) => Sharp;

/**
 * sRGB pixels of `buf` (EXIF orientation applied, the embedded ICC profile honoured, no alpha) after each operation in
 * turn. Operations are applied one at a time, through a lossless buffer, so their order is exactly the one given.
 */
export async function oracleRgb(buf: Buffer, ops: Op | Op[] = [], background = '#808080'): Promise<Rgb> {
  // Transparency is flattened on `background`: grey, as `loadRgb` does, or black, which is what a JPEG's transparency becomes.
  let current = await sharp(buf, OPEN).rotate().withIccProfile('srgb').flatten({ background }).png({ compressionLevel: 1 }).toBuffer();
  for (const op of Array.isArray(ops) ? ops : [ops]) current = await op(sharp(current, OPEN)).png({ compressionLevel: 1 }).toBuffer();
  const { data, info } = await sharp(current, OPEN).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height };
}

export interface Closeness {
  psnr: number;
  ssim: number;
  sameSize: boolean;
}

/** How close an output is to an oracle picture (the output is resampled to the oracle's size when it differs by a pixel or two). */
export async function closeTo(out: Buffer, expected: Rgb): Promise<Closeness> {
  const got = await loadRgb(out);
  if (got.width === expected.width && got.height === expected.height) return { psnr: psnr(got, expected), ssim: ssim(got, expected), sameSize: true };
  const fitted = await loadRgbAt(out, expected.width, expected.height);
  return { psnr: psnr(fitted, expected), ssim: ssim(fitted, expected), sameSize: false };
}

/** A pixel of an image at (x, y) as [r, g, b, a], from the file's bytes. */
export async function pixelAt(buf: Buffer, points: [number, number][]): Promise<number[][]> {
  const { data, info } = await sharp(buf, OPEN).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return points.map(([x, y]) => {
    const cx = Math.max(0, Math.min(info.width - 1, x));
    const cy = Math.max(0, Math.min(info.height - 1, y));
    const i = (cy * info.width + cx) * 4;
    return [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
  });
}

export const near = (a: number[], b: number[], tol = 6): boolean => a.slice(0, 3).every((v, i) => Math.abs(v - b[i]!) <= tol);

/** The pixels of `rgb` shrunk by a whole factor `k`, each output pixel the average of a k x k block. */
export function shrink(rgb: Rgb, k: number): Rgb {
  if (k <= 1) return rgb;
  const w = Math.floor(rgb.width / k);
  const h = Math.floor(rgb.height / k);
  const data = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let dy = 0; dy < k; dy++) for (let dx = 0; dx < k; dx++) sum += rgb.data[((y * k + dy) * rgb.width + x * k + dx) * 3 + c]!;
        data[(y * w + x) * 3 + c] = Math.round(sum / (k * k));
      }
    }
  }
  return { data, width: w, height: h };
}

/**
 * SSIM of two pictures that differ in canvas size by a pixel or two (an expanded rotation): both are cropped to their common
 * centre and shrunk until a one-pixel shift is a fraction of a pixel, then compared.
 */
export function ssimCentred(a: Rgb, b: Rgb, target = 220): number {
  const w = Math.min(a.width, b.width);
  const h = Math.min(a.height, b.height);
  const cut = (r: Rgb): Rgb => {
    const left = Math.floor((r.width - w) / 2);
    const top = Math.floor((r.height - h) / 2);
    const data = new Uint8Array(w * h * 3);
    for (let y = 0; y < h; y++) data.set(r.data.subarray(((top + y) * r.width + left) * 3, ((top + y) * r.width + left + w) * 3), y * w * 3);
    return { data, width: w, height: h };
  };
  const k = Math.max(1, Math.ceil(Math.max(w, h) / target));
  return ssim(shrink(cut(a), k), shrink(cut(b), k));
}
