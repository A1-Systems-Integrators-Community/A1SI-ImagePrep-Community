// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The AI-detection score (heuristic-v2.1): ten tests, each 0 (natural) to 1 (AI), a weighted
// composite, JPEG-only tests skipped for other formats with their weight redistributed. The tests read integer sums and
// small histograms, never float copies of the image, so the scorer holds a few bytes per pixel beside the decoded image.
// The thresholds are held by the corpus comparison (`test/corpus.test.ts`): the scores agree with the reference scores
// stored there.

import type { Codec, DecodedImage, PixelImage } from './codec.js';
import { fft2Float64 } from './fft.js';
import { roundToDigits } from '@imageprep/pixels';
import { grayPil } from './filters.js';
import { polyfitLine, sigmoidScore, std } from './numeric.js';
import {
  COMPONENTS_CONFIGURATION,
  FILE_SOURCE,
  FLASHPIX_VERSION,
  LENS_MODEL,
  LENS_SPECIFICATION,
  summarizeExif,
  withoutHeaders,
  type ExifSummarizer,
} from './exif-tags.js';

export const ENGINE_NAME = 'heuristic-v2.1';

export const SCORING_TESTS = [
  { key: 'exif_presence', label: 'EXIF Metadata', weight: 0.15 },
  { key: 'jpeg_artifacts', label: 'JPEG Artifacts', weight: 0.08 },
  { key: 'noise_uniformity', label: 'Noise Uniformity', weight: 0.12 },
  { key: 'frequency_spectrum', label: 'Frequency Spectrum', weight: 0.14 },
  { key: 'color_correlation', label: 'Color Channel Correlation', weight: 0.12 },
  { key: 'chromatic_aberration', label: 'Chromatic Aberration', weight: 0.08 },
  { key: 'vignetting', label: 'Vignetting', weight: 0.06 },
  { key: 'edge_consistency', label: 'Edge Sharpness Consistency', weight: 0.1 },
  { key: 'saturation_distribution', label: 'Saturation Distribution', weight: 0.07 },
  { key: 'jpeg_double_compression', label: 'JPEG Double Compression', weight: 0.08 },
] as const;

export type TestKey = (typeof SCORING_TESTS)[number]['key'];

export interface TestResult {
  key: string;
  label: string;
  score: number | null;
  weight: number;
  skipped?: true;
}

export interface ScoreResult {
  score: number;
  tests: TestResult[];
}

const JPEG_ONLY: ReadonlySet<string> = new Set(['jpeg_artifacts', 'jpeg_double_compression']);

/**
 * A test's stored score: its result rounded to 4 places, with a non-finite value made the neutral 0.5. A stored NaN
 * would clamp the composite to 1.0, so the neutral score is taken rather than a 1.0 built on a measurement that failed.
 */
export function testScore(raw: number): number {
  return Number.isFinite(raw) ? roundToDigits(raw, 4) : 0.5;
}

// ---- Pixel views ---------------------------------------------------------------------------------------------------

/** The grey plane of an image, ITU-R 601-2 luma (grey stays as it is). */
export function grayOf(image: PixelImage): Uint8Array {
  if (image.channels === 1) return image.data;
  const n = image.width * image.height;
  const out = new Uint8Array(n);
  const d = image.data;
  for (let i = 0, j = 0; i < n; i++, j += 3)
    out[i] = grayPil(d[j] as number, d[j + 1] as number, d[j + 2] as number);
  return out;
}

function rgbChannel(image: PixelImage, c: number): number {
  return image.channels === 1 ? 0 : c;
}

/** Pixel (x, y) channel c of an image as an RGB triple view (grey repeats). */
function px(image: PixelImage, i: number, c: number): number {
  return image.data[image.channels === 1 ? i : i * 3 + c] as number;
}

// ---- The tests -----------------------------------------------------------------------------------------------------

export function checkExifPresence(
  format: string,
  webpExtended: boolean,
  block: Uint8Array | null,
  summarize: ExifSummarizer,
): number {
  const headerless = block ? withoutHeaders(block) : new Uint8Array(0);
  if (headerless.length === 0) {
    // an MPO with no EXIF block scores as a JPEG does
    const canHoldIt = format === 'jpeg' || format === 'mpo' || (format === 'webp' && webpExtended);
    return canHoldIt ? 0.9 : 0.5;
  }
  const exif = summarize(headerless);
  if (!exif.valid) return 0.5;
  const tags = exif.tags;
  const size = (name: 'GPS' | '0th' | 'Exif' | '1st'): number => tags[name]?.size ?? 0;
  const fieldCount = size('0th') + size('Exif') + size('GPS') + size('1st');
  if (fieldCount === 0) return 0.9;
  if (fieldCount < 5) return 0.6;
  if (fieldCount < 15) return 0.3;
  let bonus = 0;
  if (size('GPS') >= 4) bonus += 0.02;
  if (size('1st') >= 2 && exif.hasThumbnail) bonus += 0.02;
  const ifd = tags.Exif ?? new Set<number>();
  if (ifd.has(LENS_MODEL) || ifd.has(LENS_SPECIFICATION)) bonus += 0.02;
  if ([COMPONENTS_CONFIGURATION, FLASHPIX_VERSION, FILE_SOURCE].every((t) => ifd.has(t)))
    bonus += 0.02;
  return Math.max(0.02, 0.1 - bonus);
}

export function checkJpegArtifacts(
  gray: Uint8Array,
  cols: number,
  rows: number,
  format: string,
): number {
  if (format && format !== 'jpeg') return 0.5;
  if (rows < 16 || cols < 16) return 0.5;
  let total = 0;
  let boundary = 0;
  for (let y = 1; y < rows - 1; y++) {
    const o = y * cols;
    for (let x = 0; x < cols - 1; x++) {
      const g = Math.abs((gray[o + x + 1] as number) - (gray[o + x] as number));
      total += g;
      if ((x & 7) === 7) boundary += g;
    }
  }
  let boundaryColumns = 0;
  for (let x = 7; x < cols - 1; x += 8) boundaryColumns++;
  const boundaryCount = (rows - 2) * boundaryColumns;
  const interiorCount = (rows - 2) * (cols - 1) - boundaryCount;
  if (!boundaryCount || !interiorCount) return 0.5;
  const boundaryMean = boundary / boundaryCount;
  const interiorMean = (total - boundary) / interiorCount;
  if (interiorMean === 0) return 0.5;
  return sigmoidScore(boundaryMean / interiorMean, 1.05, 15, 0.1, 0.8, true);
}

export function checkNoiseUniformity(gray: Uint8Array, cols: number, rows: number): number {
  if (rows < 64 || cols < 64) return 0.5;
  const h = rows - 1;
  const w = cols - 1;
  const th = Math.floor(h / 4);
  const tw = Math.floor(w / 4);
  const stds: number[] = [];
  for (let tr = 0; tr < 4; tr++) {
    for (let tc = 0; tc < 4; tc++) {
      let sum = 0;
      let sq = 0;
      const n = th * tw;
      for (let y = tr * th; y < (tr + 1) * th; y++) {
        for (let x = tc * tw; x < (tc + 1) * tw; x++) {
          const b = gray[y * cols + x] as number;
          const v =
            Math.abs((gray[(y + 1) * cols + x] as number) - b) +
            Math.abs((gray[y * cols + x + 1] as number) - b);
          sum += v;
          sq += v * v;
        }
      }
      const m = sum / n;
      stds.push(Math.sqrt(Math.max(0, sq / n - m * m)));
    }
  }
  const meanStd = stds.reduce((a, b) => a + b, 0) / stds.length;
  if (meanStd === 0) return 0.9;
  return sigmoidScore(std(stds) / meanStd, 0.25, 8, 0.1, 0.8, true);
}

export function checkFrequencySpectrum(gray: Uint8Array, cols: number, rows: number): number {
  if (rows < 64 || cols < 64) return 0.5;
  const crop = Math.min(512, rows, cols);
  const cy = rows >> 1;
  const cx = cols >> 1;
  const half = crop >> 1;
  const n = 2 * half;
  const re = new Float64Array(n * n);
  const im = new Float64Array(n * n);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++)
      re[y * n + x] = gray[(cy - half + y) * cols + (cx - half + x)] as number;
  fft2Float64(re, im, n, n);
  const centre = n >> 1;
  const maxRadius = centre;
  const sums = new Float64Array(maxRadius + 1);
  const counts = new Float64Array(maxRadius + 1);
  for (let sy = 0; sy < n; sy++) {
    const uy = (sy + n - (n >> 1)) % n;
    for (let sx = 0; sx < n; sx++) {
      const radius = Math.trunc(Math.sqrt((sy - centre) ** 2 + (sx - centre) ** 2));
      if (radius >= maxRadius) continue;
      const ux = (sx + n - (n >> 1)) % n;
      const k = uy * n + ux;
      sums[radius] =
        (sums[radius] as number) + Math.log1p(Math.hypot(re[k] as number, im[k] as number));
      counts[radius] = (counts[radius] as number) + 1;
    }
  }
  const radial = new Float64Array(maxRadius);
  for (let r = 0; r < maxRadius; r++)
    if ((counts[r] as number) > 0) radial[r] = (sums[r] as number) / (counts[r] as number);
  if (radial.length < 10) return 0.5;
  const profile = radial.subarray(3, maxRadius - 2);
  if (profile.length < 10) return 0.5;
  const { slope, intercept } = polyfitLine(profile);
  const residual = new Float64Array(profile.length);
  let peak = 0;
  for (let i = 0; i < profile.length; i++) {
    residual[i] = (profile[i] as number) - (slope * i + intercept);
    peak = Math.max(peak, Math.abs(residual[i] as number));
  }
  return sigmoidScore(peak / (std(residual) + 1e-8), 4, 1, 0.15, 0.85, false);
}

export function checkColorCorrelation(image: PixelImage): number {
  const { width: w, height: h } = image;
  if (h < 64 || w < 64) return 0.5;
  const n = (h - 1) * (w - 1);
  if (n < 100) return 0.5;
  const sums = [0, 0, 0];
  const squares = [0, 0, 0];
  const prod: Record<string, number> = { '0,1': 0, '0,2': 0, '1,2': 0 };
  const res = [0, 0, 0];
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const i = y * w + x;
      for (let c = 0; c < 3; c++) {
        const cc = rgbChannel(image, c);
        const r = px(image, i + w, cc) - px(image, i, cc);
        res[c] = r;
        sums[c] = (sums[c] as number) + r;
        squares[c] = (squares[c] as number) + r * r;
      }
      prod['0,1'] = (prod['0,1'] as number) + (res[0] as number) * (res[1] as number);
      prod['0,2'] = (prod['0,2'] as number) + (res[0] as number) * (res[2] as number);
      prod['1,2'] = (prod['1,2'] as number) + (res[1] as number) * (res[2] as number);
    }
  }
  const correlation = (a: number, b: number): number => {
    const sa = n * (squares[a] as number) - (sums[a] as number) ** 2;
    const sb = n * (squares[b] as number) - (sums[b] as number) ** 2;
    if (!sa || !sb) return Number.NaN;
    const r =
      (n * (prod[`${a},${b}`] as number) - (sums[a] as number) * (sums[b] as number)) /
      Math.sqrt(sa * sb);
    return Math.max(-1, Math.min(1, r));
  };
  const mean =
    (Math.abs(correlation(0, 1)) + Math.abs(correlation(0, 2)) + Math.abs(correlation(1, 2))) / 3;
  return sigmoidScore(mean, 0.75, 10, 0.1, 0.9, false);
}

/** The 90th percentile (linear) of integer values 0..255 held as a histogram. */
function histPercentile(hist: Float64Array, total: number, q: number): number {
  const pos = ((total - 1) * q) / 100;
  const lo = Math.floor(pos);
  const hi = Math.min(lo + 1, total - 1);
  let acc = 0;
  let a = 0;
  let b = 0;
  let gotLo = false;
  for (let v = 0; v < hist.length; v++) {
    acc += hist[v] as number;
    if (!gotLo && acc > lo) {
      a = v;
      gotLo = true;
    }
    if (acc > hi) {
      b = v;
      break;
    }
  }
  return a + (b - a) * (pos - lo);
}

export function checkChromaticAberration(image: PixelImage): number {
  const { width: w, height: h } = image;
  if (h < 128 || w < 128) return 0.5;
  const chan = (x: number, y: number, c: number): number =>
    px(image, y * w + x, c === 0 ? rgbChannel(image, 0) : rgbChannel(image, 2));
  const edgeOffset = (r0: number, r1: number, c0: number, c1: number): number => {
    const hist = new Float64Array(256);
    let total = 0;
    for (let y = r0; y < r1; y++) {
      for (let x = c0; x < c1 - 1; x++) {
        hist[Math.abs(chan(x + 1, y, 0) - chan(x, y, 0))]!++;
        total++;
      }
    }
    if (total === 0) return 0;
    const threshold = histPercentile(hist, total, 90);
    let count = 0;
    let sum = 0;
    for (let y = r0; y < r1; y++) {
      for (let x = c0; x < c1 - 1; x++) {
        const re = Math.abs(chan(x + 1, y, 0) - chan(x, y, 0));
        if (re > threshold) {
          count++;
          sum += Math.abs(re - Math.abs(chan(x + 1, y, 2) - chan(x, y, 2)));
        }
      }
    }
    return count < 10 ? 0 : sum / count;
  };
  const margin = Math.floor(Math.min(h, w) / 6);
  const top = edgeOffset(0, margin, 0, w);
  const bottom = edgeOffset(h - margin, h, 0, w);
  const left = edgeOffset(0, h, 0, margin);
  const right = edgeOffset(0, h, w - margin, w);
  const peripheral = (top + bottom + left + right) / 4;
  const ch = Math.floor(h / 4);
  const cw = Math.floor(w / 4);
  const centre = edgeOffset(ch, h - ch, cw, w - cw);
  if (centre === 0) return 0.5;
  return sigmoidScore(peripheral / (centre + 1e-8), 1, 6, 0.1, 0.85, true);
}

export function checkVignetting(gray: Uint8Array, cols: number, rows: number): number {
  if (rows < 128 || cols < 128) return 0.5;
  const margin = Math.floor(Math.min(rows, cols) / 6);
  const regionMean = (r0: number, r1: number, c0: number, c1: number): number => {
    let s = 0;
    for (let y = r0; y < r1; y++) for (let x = c0; x < c1; x++) s += gray[y * cols + x] as number;
    return s / ((r1 - r0) * (c1 - c0));
  };
  const corners =
    (regionMean(0, margin, 0, margin) +
      regionMean(0, margin, cols - margin, cols) +
      regionMean(rows - margin, rows, 0, margin) +
      regionMean(rows - margin, rows, cols - margin, cols)) /
    4;
  const ch = Math.floor(rows / 4);
  const cw = Math.floor(cols / 4);
  const centre = regionMean(ch, rows - ch, cw, cols - cw);
  if (centre === 0) return 0.5;
  return sigmoidScore((centre - corners) / centre, 0.04, 50, 0.1, 0.85, true);
}

export function checkEdgeConsistency(gray: Uint8Array, cols: number, rows: number): number {
  if (rows < 128 || cols < 128) return 0.5;
  const h = rows - 2;
  const w = cols - 2;
  const th = Math.floor(h / 4);
  const tw = Math.floor(w / 4);
  const sharp: number[] = [];
  for (let tr = 0; tr < 4; tr++) {
    for (let tc = 0; tc < 4; tc++) {
      const hist = new Float64Array(1021);
      for (let y = 0; y < th; y++) {
        for (let x = 0; x < tw; x++) {
          const yy = tr * th + y + 1;
          const xx = tc * tw + x + 1;
          const c = gray[yy * cols + xx] as number;
          const l =
            (gray[(yy + 1) * cols + xx] as number) +
            (gray[(yy - 1) * cols + xx] as number) +
            (gray[yy * cols + xx + 1] as number) +
            (gray[yy * cols + xx - 1] as number) -
            4 * c;
          hist[Math.abs(l)]!++;
        }
      }
      sharp.push(histPercentile(hist, th * tw, 95));
    }
  }
  const mean = sharp.reduce((a, b) => a + b, 0) / sharp.length;
  if (mean === 0) return 0.5;
  return sigmoidScore(std(sharp) / mean, 0.22, 12, 0.1, 0.85, true);
}

export function checkSaturation(image: PixelImage): number {
  const { width: w, height: h } = image;
  if (h < 64 || w < 64) return 0.5;
  const counts = new Float64Array(65536);
  const n = w * h;
  const d = image.data;
  if (image.channels === 1)
    for (let i = 0; i < n; i++) counts[((d[i] as number) << 8) | (d[i] as number)]!++;
  else {
    for (let i = 0, j = 0; i < n; i++, j += 3) {
      const r = d[j] as number;
      const g = d[j + 1] as number;
      const b = d[j + 2] as number;
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      counts[(mx << 8) | mn]!++;
    }
  }
  let total = 0;
  let sumV = 0;
  let present = 0;
  const idx: number[] = [];
  const val: number[] = [];
  for (let k = 0; k < 65536; k++) {
    const c = counts[k] as number;
    if (c === 0) continue;
    const cmax = (k >> 8) / 255;
    const cmin = (k & 255) / 255;
    const s = cmax > 0 ? (cmax - cmin) / (cmax + 1e-8) : 0;
    idx.push(c);
    val.push(s);
    total += c;
    sumV += c * s;
    present++;
  }
  const meanSat = sumV / total;
  let var2 = 0;
  for (let i = 0; i < present; i++)
    var2 += (idx[i] as number) * ((val[i] as number) - meanSat) ** 2;
  const stdSat = Math.sqrt(var2 / total);
  if (stdSat === 0 || present === 1) return 0.5;
  let m3 = 0;
  let m4 = 0;
  for (let i = 0; i < present; i++) {
    const z = ((val[i] as number) - meanSat) / stdSat;
    m3 += (idx[i] as number) * z ** 3;
    m4 += (idx[i] as number) * z ** 4;
  }
  const skew = m3 / total;
  const kurt = m4 / total - 3;
  const satScore = sigmoidScore(meanSat, 0.3, 8, 0, 0.3, false);
  const skewScore = sigmoidScore(skew, 0.5, 3, 0, 0.3, true);
  const kurtScore = sigmoidScore(kurt, 0, 2, 0, 0.3, true);
  return Math.min(1, satScore + skewScore + kurtScore + 0.1);
}

export async function checkJpegDoubleCompression(
  original: PixelImage,
  format: string,
  codec: Codec,
  signal?: AbortSignal,
): Promise<number> {
  if (format && format !== 'jpeg') return 0.5;
  const { width: w, height: h } = original;
  if (h < 64 || w < 64) return 0.5;
  const errors: number[] = [];
  for (let q = 60; q < 100; q += 5) {
    signal?.throwIfAborted();
    const bytes = await codec.encodeJpeg(original, q, '4:2:0');
    const back = await codec.decodeJpeg(bytes);
    if (back.width === w && back.height === h) {
      let squared = 0;
      const a = original.data;
      const b = back.data;
      // both sides compared as RGB: a grey source repeats its channel, so the mean over three channels equals the grey's
      if (original.channels === back.channels)
        for (let i = 0; i < a.length; i++) squared += ((a[i] as number) - (b[i] as number)) ** 2;
      else
        for (let i = 0; i < w * h; i++)
          for (let c = 0; c < 3; c++) squared += (px(original, i, c) - px(back, i, c)) ** 2;
      const samples = original.channels === back.channels ? a.length : w * h * 3;
      errors.push(Math.sqrt(squared / samples));
    } else errors.push(0);
  }
  if (Math.max(...errors) === 0) return 0.5;
  const diffs = errors.slice(1).map((e, i) => e - (errors[i] as number));
  const signs = diffs.map((d) => Math.sign(d));
  let signChanges = 0;
  for (let i = 1; i < signs.length; i++) if (signs[i] !== signs[i - 1]) signChanges++;
  let minIdx = 0;
  for (let i = 1; i < errors.length; i++)
    if ((errors[i] as number) < (errors[minIdx] as number)) minIdx = i;
  let dip = 0;
  if (minIdx >= 1 && minIdx <= errors.length - 2) {
    dip =
      ((errors[minIdx - 1] as number) + (errors[minIdx + 1] as number)) / 2 -
      (errors[minIdx] as number);
  }
  const meanErr = errors.reduce((a, b) => a + b, 0) / errors.length;
  const evidence = signChanges * 0.15 + (dip / (meanErr + 1e-8)) * 5;
  return sigmoidScore(evidence, 0.4, 5, 0.1, 0.8, true);
}

// ---- Composite -----------------------------------------------------------------------------------------------------

export interface ScoreOptions {
  codec: Codec;
  summarizeExif?: ExifSummarizer;
  signal?: AbortSignal;
  log?: (message: string) => void;
}

/** `compute_heuristic_score(raw_bytes)`: decode, run the ten tests, weight them. */
export async function computeHeuristicScore(
  bytes: Uint8Array,
  options: ScoreOptions,
): Promise<ScoreResult> {
  const { codec, signal } = options;
  const summarize = options.summarizeExif ?? summarizeExif;
  const decoded: DecodedImage = await codec.decode(bytes);
  const webpExtended =
    decoded.format === 'webp' && String.fromCharCode(...bytes.subarray(12, 16)) === 'VP8X';
  const isJpeg = decoded.format === 'jpeg';
  let measured: PixelImage = decoded;
  if (decoded.tagged) measured = await decoded.toSrgb();
  let grayMeasured: Uint8Array | null = null;
  const gMeasured = (): Uint8Array => (grayMeasured ??= grayOf(measured));

  const skippedWeight = SCORING_TESTS.filter((t) => JPEG_ONLY.has(t.key)).reduce(
    (a, t) => a + t.weight,
    0,
  );
  const weightScale = isJpeg ? 1 : 1 / (1 - skippedWeight);
  const tests: TestResult[] = [];
  let composite = 0;
  for (const def of SCORING_TESTS) {
    signal?.throwIfAborted();
    if (JPEG_ONLY.has(def.key) && !isJpeg) {
      tests.push({ key: def.key, label: def.label, score: null, weight: 0, skipped: true });
      continue;
    }
    let score: number;
    try {
      score = await runTest(
        def.key,
        decoded,
        measured,
        gMeasured,
        webpExtended,
        summarize,
        codec,
        signal,
      );
    } catch (error) {
      if (signal?.aborted) throw error;
      options.log?.(`Scoring test ${def.key} failed, using neutral 0.5`);
      score = 0.5;
    }
    score = testScore(score);
    const weight = roundToDigits(def.weight * weightScale, 6);
    tests.push({ key: def.key, label: def.label, score, weight });
    composite += score * weight;
  }
  return { score: roundToDigits(Math.max(0, Math.min(1, composite)), 4), tests };
}

async function runTest(
  key: TestKey,
  decoded: DecodedImage,
  measured: PixelImage,
  gMeasured: () => Uint8Array,
  webpExtended: boolean,
  summarize: ExifSummarizer,
  codec: Codec,
  signal: AbortSignal | undefined,
): Promise<number> {
  const { width, height } = measured;
  switch (key) {
    case 'exif_presence':
      return checkExifPresence(decoded.format, webpExtended, decoded.exif, summarize);
    case 'jpeg_artifacts':
      return checkJpegArtifacts(grayOf(decoded), decoded.width, decoded.height, decoded.format);
    case 'noise_uniformity':
      return checkNoiseUniformity(gMeasured(), width, height);
    case 'frequency_spectrum':
      return checkFrequencySpectrum(gMeasured(), width, height);
    case 'color_correlation':
      return checkColorCorrelation(measured);
    case 'chromatic_aberration':
      return checkChromaticAberration(measured);
    case 'vignetting':
      return checkVignetting(gMeasured(), width, height);
    case 'edge_consistency':
      return checkEdgeConsistency(gMeasured(), width, height);
    case 'saturation_distribution':
      return checkSaturation(measured);
    case 'jpeg_double_compression':
      return checkJpegDoubleCompression(decoded, decoded.format, codec, signal);
  }
}
