// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Image measurements the proofs use as evidence: a similarity to a reference (PSNR, SSIM, a perceptual hash), tone and
 * colour statistics, sharpness, noise, and the skew of a page of text. They are computed from decoded pixels on a
 * common grid and written to be deterministic. They are evidence, not the app's own numbers: the app's quality
 * validation is checked against them, not the other way round.
 */
import sharp, { type OverlayOptions } from 'sharp';

export interface Gray {
  data: Float32Array;
  width: number;
  height: number;
}
export interface Rgb {
  data: Uint8Array;
  width: number;
  height: number;
}

const OPEN = { failOn: 'none' as const, limitInputPixels: false };

/** sRGB pixels, alpha flattened on mid grey, at most `edge` px on the long side (aspect kept). */
export async function loadRgb(input: Buffer, edge?: number, background = '#808080'): Promise<Rgb> {
  let pipeline = sharp(input, OPEN).rotate().toColourspace('srgb');
  if (edge) pipeline = pipeline.resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true, kernel: 'lanczos3' });
  const { data, info } = await pipeline.flatten({ background }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height };
}

/** The same picture at exactly `width` x `height` (for comparing an output with its source at the output's size). */
export async function loadRgbAt(input: Buffer, width: number, height: number, background = '#808080'): Promise<Rgb> {
  const { data, info } = await sharp(input, OPEN).rotate().toColourspace('srgb').resize(width, height, { fit: 'fill', kernel: 'lanczos3' }).flatten({ background }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data.buffer, data.byteOffset, data.length), width: info.width, height: info.height };
}

export function toGray(rgb: Rgb): Gray {
  const n = rgb.width * rgb.height;
  const data = new Float32Array(n);
  for (let i = 0; i < n; i++) data[i] = 0.299 * rgb.data[i * 3]! + 0.587 * rgb.data[i * 3 + 1]! + 0.114 * rgb.data[i * 3 + 2]!;
  return { data, width: rgb.width, height: rgb.height };
}

export function psnr(a: Rgb, b: Rgb): number {
  if (a.width !== b.width || a.height !== b.height) throw new Error('psnr needs the same size');
  let sum = 0;
  for (let i = 0; i < a.data.length; i++) {
    const d = a.data[i]! - b.data[i]!;
    sum += d * d;
  }
  const mse = sum / a.data.length;
  return mse === 0 ? 100 : 10 * Math.log10((255 * 255) / mse);
}

/** Mean SSIM over the luma plane (uniform 7x7 window by summed-area tables; the constants of the usual definition). */
export function ssim(a: Rgb, b: Rgb): number {
  if (a.width !== b.width || a.height !== b.height) throw new Error('ssim needs the same size');
  const ga = toGray(a);
  const gb = toGray(b);
  const { width: w, height: h } = ga;
  const win = 7;
  // Undefined for a picture smaller than the window: NaN, which no threshold accepts (1 would pass any content).
  if (w < win || h < win) return Number.NaN;
  const stride = w + 1;
  const table = () => new Float64Array(stride * (h + 1));
  const sa = table();
  const sb = table();
  const saa = table();
  const sbb = table();
  const sab = table();
  for (let y = 0; y < h; y++) {
    let ra = 0;
    let rb = 0;
    let raa = 0;
    let rbb = 0;
    let rab = 0;
    for (let x = 0; x < w; x++) {
      const p = ga.data[y * w + x]!;
      const q = gb.data[y * w + x]!;
      ra += p;
      rb += q;
      raa += p * p;
      rbb += q * q;
      rab += p * q;
      const i = (y + 1) * stride + x + 1;
      const up = y * stride + x + 1;
      sa[i] = sa[up]! + ra;
      sb[i] = sb[up]! + rb;
      saa[i] = saa[up]! + raa;
      sbb[i] = sbb[up]! + rbb;
      sab[i] = sab[up]! + rab;
    }
  }
  const box = (t: Float64Array, x: number, y: number): number => t[(y + win) * stride + x + win]! - t[y * stride + x + win]! - t[(y + win) * stride + x]! + t[y * stride + x]!;
  const n = win * win;
  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;
  let total = 0;
  let count = 0;
  for (let y = 0; y + win <= h; y += 2) {
    for (let x = 0; x + win <= w; x += 2) {
      const ma = box(sa, x, y) / n;
      const mb = box(sb, x, y) / n;
      const va = (box(saa, x, y) - n * ma * ma) / (n - 1);
      const vb = (box(sbb, x, y) - n * mb * mb) / (n - 1);
      const cov = (box(sab, x, y) - n * ma * mb) / (n - 1);
      total += ((2 * ma * mb + c1) * (2 * cov + c2)) / ((ma * ma + mb * mb + c1) * (va + vb + c2));
      count += 1;
    }
  }
  return total / count;
}

/** A 64-bit difference hash of the picture, as 8 bytes: two renderings of one picture are a few bits apart. */
export async function dhash(input: Buffer, background = '#808080'): Promise<Uint8Array> {
  const { data } = await sharp(input, OPEN).rotate().flatten({ background }).greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  const out = new Uint8Array(8);
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      if (data[y * 9 + x]! > data[y * 9 + x + 1]!) out[y] = out[y]! | (1 << x);
    }
  }
  return out;
}

export function hamming(a: Uint8Array, b: Uint8Array): number {
  let bits = 0;
  for (let i = 0; i < a.length; i++) {
    let v = a[i]! ^ b[i]!;
    while (v) {
      bits += v & 1;
      v >>= 1;
    }
  }
  return bits;
}

export interface ToneStats {
  meanLuma: number;
  stdLuma: number;
  /** 1st and 99th percentile of luma: the used range. */
  p1: number;
  p99: number;
  meanSaturation: number;
  mean: [number, number, number];
  /** Share of pixels at 0-2 and at 253-255. */
  clippedLow: number;
  clippedHigh: number;
  /** Largest gap between the channel means: a colour cast shows here. */
  castSpread: number;
}

export function toneStats(rgb: Rgb): ToneStats {
  const n = rgb.width * rgb.height;
  const hist = new Uint32Array(256);
  let sum = 0;
  let sum2 = 0;
  let sat = 0;
  const mean: [number, number, number] = [0, 0, 0];
  let low = 0;
  let high = 0;
  for (let i = 0; i < n; i++) {
    const r = rgb.data[i * 3]!;
    const g = rgb.data[i * 3 + 1]!;
    const b = rgb.data[i * 3 + 2]!;
    const y = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    hist[y] = hist[y]! + 1;
    sum += y;
    sum2 += y * y;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    sat += max === 0 ? 0 : (max - min) / max;
    mean[0] += r;
    mean[1] += g;
    mean[2] += b;
    if (y <= 2) low += 1;
    if (y >= 253) high += 1;
  }
  const percentile = (p: number): number => {
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v]!;
      if (acc >= p * n) return v;
    }
    return 255;
  };
  const m = sum / n;
  const channel = mean.map((v) => v / n) as [number, number, number];
  return {
    meanLuma: m,
    stdLuma: Math.sqrt(Math.max(0, sum2 / n - m * m)),
    p1: percentile(0.01),
    p99: percentile(0.99),
    meanSaturation: sat / n,
    mean: channel,
    clippedLow: low / n,
    clippedHigh: high / n,
    castSpread: Math.max(...channel) - Math.min(...channel),
  };
}

/** Variance of the Laplacian of the luma plane: higher is sharper (comparable between images of one size). */
export function sharpness(gray: Gray): number {
  const { data, width: w, height: h } = gray;
  let sum = 0;
  let sum2 = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const l = data[i - w]! + data[i + w]! + data[i - 1]! + data[i + 1]! - 4 * data[i]!;
      sum += l;
      sum2 += l * l;
      n += 1;
    }
  }
  const m = sum / n;
  return sum2 / n - m * m;
}

/** Immerkaer's fast estimate of the standard deviation of white noise in the luma plane. */
export function noiseSigma(gray: Gray): number {
  const { data, width: w, height: h } = gray;
  let sum = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const v =
        data[i - w - 1]! - 2 * data[i - w]! + data[i - w + 1]! - 2 * data[i - 1]! + 4 * data[i]! - 2 * data[i + 1]! + data[i + w - 1]! - 2 * data[i + w]! + data[i + w + 1]!;
      sum += Math.abs(v);
    }
  }
  return (Math.sqrt(Math.PI / 2) * sum) / (6 * (w - 2) * (h - 2));
}

/**
 * The tilt of a page of text in degrees (counter-clockwise positive), found where the row-sum profile of the dark pixels
 * is most peaked: a straight page has sharp text lines, a tilted one smears them.
 */
export async function skewDegrees(input: Buffer): Promise<number> {
  const small = await sharp(input, OPEN).rotate().flatten({ background: '#ffffff' }).greyscale().resize({ width: 700, withoutEnlargement: false }).normalise().toBuffer();
  let best = 0;
  let bestScore = -1;
  const score = async (angle: number): Promise<number> => {
    const { data, info } = await sharp(small).rotate(-angle, { background: '#ffffff' }).threshold(140).raw().toBuffer({ resolveWithObject: true });
    const rows = new Float64Array(info.height);
    for (let y = 0; y < info.height; y++) {
      let dark = 0;
      for (let x = 0; x < info.width; x++) if (data[y * info.width + x]! < 128) dark += 1;
      rows[y] = dark;
    }
    let mean = 0;
    for (const r of rows) mean += r;
    mean /= rows.length;
    let variance = 0;
    for (const r of rows) variance += (r - mean) ** 2;
    return variance;
  };
  for (let angle = -6; angle <= 6.0001; angle += 0.5) {
    const s = await score(angle);
    if (s > bestScore) {
      bestScore = s;
      best = angle;
    }
  }
  for (let angle = best - 0.5; angle <= best + 0.5001; angle += 0.1) {
    const s = await score(angle);
    if (s > bestScore) {
      bestScore = s;
      best = angle;
    }
  }
  return Math.round(best * 10) / 10;
}

/** A contact sheet: each pair's input and output side by side at a common height, with a caption. */
export async function contactSheet(pairs: { label: string; before?: Buffer; after: Buffer }[], file: string, { cell = 220, columns = 3 }: { cell?: number; columns?: number } = {}): Promise<void> {
  if (pairs.length === 0) return;
  const tile = async (buf: Buffer): Promise<Buffer> =>
    sharp(buf, OPEN).rotate().flatten({ background: '#e5e5e5' }).resize({ width: cell, height: cell, fit: 'inside', background: '#e5e5e5' }).jpeg({ quality: 80 }).toBuffer();
  const caption = 22;
  const hasBefore = pairs.some((p) => p.before);
  const cellW = (hasBefore ? 2 : 1) * (cell + 6) + 10;
  const cellH = cell + caption + 8;
  const rows = Math.ceil(pairs.length / columns);
  const layers: OverlayOptions[] = [];
  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i]!;
    const x = (i % columns) * cellW;
    const y = Math.floor(i / columns) * cellH;
    let dx = 4;
    if (pair.before) {
      layers.push({ input: await tile(pair.before), left: x + dx, top: y + 4 });
      dx += cell + 6;
    }
    layers.push({ input: await tile(pair.after), left: x + dx, top: y + 4 });
    const label = pair.label.replace(/&/g, '&amp;').replace(/</g, '&lt;').slice(0, 42);
    layers.push({ input: Buffer.from(`<svg width="${cellW}" height="${caption}" xmlns="http://www.w3.org/2000/svg"><text x="6" y="16" font-family="DejaVu Sans, Arial, sans-serif" font-size="12" fill="#222">${label}</text></svg>`), left: x, top: y + cell + 6 });
  }
  await sharp({ create: { width: cellW * Math.min(columns, pairs.length), height: cellH * rows, channels: 3, background: '#ffffff' } }).composite(layers).jpeg({ quality: 78 }).toFile(file);
}
