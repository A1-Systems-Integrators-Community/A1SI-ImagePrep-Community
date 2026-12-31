// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Time and peak memory of the cv steps at `--mp` megapixels (docs/reference/engine-cv.md).
//
//   node engine/test/perf/cv.mjs [--mp 12] [--steps a,b] [--rss-limit-mib 2560] [--json out.json]
//
// Bundles the cv package with esbuild (sharp and onnxruntime-node stay external), then runs every step in a process of
// its own (a fresh RSS baseline: Node keeps freed pages) on a fresh synthetic photo of one size. RSS is sampled every
// 20 ms by a thread of its own, so a synchronous loop cannot hide a peak. Exit status 1 when a step peaks over the RSS
// limit or a child dies without a report.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

process.env.ORT_DISABLE_TELEMETRY = '1'; // for the processes this starts, as `procs/src/host.ts` does for a worker
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const here = path.dirname(fileURLToPath(import.meta.url));
const engine = path.resolve(here, '../..');
const rssLimit = Number(opt('rss-limit-mib', '2560'));

const STEPS = {
  denoise_bilateral: (cv, r) => cv.bilateralDenoise(r, 50),
  denoise_nlm: (cv, r) => cv.nlmDenoise(r, 50),
  denoise_gaussian: (cv, r) => cv.gaussianDenoise(r, 50),
  denoise_median: (cv, r) => cv.medianDenoise(r, 50),
  denoise_wavelet: (cv, r) => cv.waveletDenoise(r, 50),
  denoise_tv: (cv, r) => cv.tvDenoise(r, 30),
  dehaze: (cv, r) => cv.dehaze(r, 50),
  lens_ca_removal: (cv, r) => cv.removeChromaticAberration(r, 50),
  lens_vignette_correction: (cv, r) => cv.correctVignette(r, 50),
  lens_distortion_correction: (cv, r) => cv.correctDistortion(r, -0.2, 0.05),
  purple_fringe_removal: (cv, r) => cv.removePurpleFringe(r, 50),
  despeckle: (cv, r) => cv.despeckle(r, 80),
  dust_scratch_removal: (cv, r) => cv.dustScratchRemoval(r, 3, 20),
  moire_removal: (cv, r) => cv.moireRemoval(r, 50),
  descreen: (cv, r) => cv.descreen(r, 50),
  auto_trim: (cv, r) => cv.autoTrim(r, 10),
  remove_color_cast: (cv, r) => cv.removeColorCast(r, 'auto'),
  restore_faded: (cv, r) => cv.restoreFaded(r, 60),
  binarize_otsu: (cv, r) => cv.binarize(r, 'otsu'),
  binarize_adaptive: (cv, r) => cv.binarize(r, 'adaptive', 11),
  binarize_sauvola: (cv, r) => cv.binarize(r, 'sauvola', 15),
  invert_negative: (cv, r) => cv.invertNegative(r),
  deskew: (cv, r) => cv.deskew(r),
  content_dewarp: (cv, r) => cv.contentDewarp(r, 50),
  detect_faces: (cv, r) => cv.detectFaces(r),
};

function makePhoto(width, height) {
  const data = new Uint8Array(width * height * 3);
  let s = 0x9e3779b9;
  const next = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const edge = ((x >> 6) + (y >> 6)) & 1 ? 40 : 0; // a checker of soft blocks: edges for Canny and the Hough accumulator
      const base = 90 + (120 * x) / width + (40 * y) / height + edge;
      const n = (next() - 0.5) * 16;
      data[i] = base + n;
      data[i + 1] = base * 0.9 + n;
      data[i + 2] = base * 0.8 + n;
    }
  }
  return { width, height, channels: 3, depth: 8, data, colorSpace: 'srgb', icc: null };
}

if (args.includes('--child')) {
  const bundle = opt('bundle', '');
  const step = opt('child', '');
  const mp = Number(opt('mp', '12'));
  const cv = await import(pathToFileURL(bundle).href);
  // the bundle moves import.meta.url: the model is found by path, as the packaged engine does
  cv.setFaceModelPath(path.join(engine, 'packages/cv/assets/face_detection_yunet_2023mar.onnx'));
  const shared = new Float64Array(new SharedArrayBuffer(16));
  new Worker(
    `const { workerData } = require('node:worker_threads');
     const peak = workerData.peak;
     setInterval(() => { const r = process.memoryUsage.rss(); if (r > peak[0]) peak[0] = r; }, 20);`,
    { eval: true, workerData: { peak: shared } },
  ).unref();
  const width = Math.round(Math.sqrt((mp * 1e6 * 4) / 3));
  const height = Math.round((mp * 1e6) / width);
  if (opt('threads', '')) cv.setNlmThreads(Number(opt('threads', '1')));
  const raster = makePhoto(width, height);
  global.gc?.();
  const MiB = 1024 * 1024;
  const base = process.memoryUsage.rss() / MiB;
  shared[0] = process.memoryUsage.rss();
  const t0 = performance.now();
  let refused = '';
  try {
    await STEPS[step](cv, raster);
  } catch (error) {
    // a step may refuse (deskew of a 50 MP image would grow past the limit): that is a measured answer, not a crash
    if (error?.constructor?.name !== 'StepError') throw error;
    refused = error.message;
  }
  const seconds = (performance.now() - t0) / 1000;
  const peak = Math.max(shared[0], process.memoryUsage.rss()) / MiB;
  const row = {
    step,
    megapixels: Number(((width * height) / 1e6).toFixed(1)),
    seconds: Number(seconds.toFixed(1)),
    peakMiB: Math.round(peak),
    overBaseMiB: Math.round(peak - base),
    bytesPerPixel: Number((((peak - base) * MiB) / (width * height)).toFixed(1)),
    ...(refused ? { refused } : {}),
    ...(step === 'denoise_nlm' ? { threads: cv.nlmThreads({ width, height }) } : {}),
  };
  writeFileSync(opt('json', ''), JSON.stringify(row));
  process.exit(0);
}

const cache = path.join(engine, 'node_modules/.cache/imageprep-perf');
mkdirSync(cache, { recursive: true });
const bundle = path.join(cache, 'cv.mjs');
const { build } = await import('esbuild');
await build({
  entryPoints: [path.join(engine, 'packages/cv/src/index.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  external: ['sharp', 'onnxruntime-node'],
  outfile: bundle,
  logLevel: 'error',
});
const names = opt('steps', '') ? opt('steps', '').split(',') : Object.keys(STEPS);
const tmp = path.join(cache, 'cv-one.json');
const rows = [];
const failures = [];
for (const step of names) {
  rmSync(tmp, { force: true });
  const r = spawnSync(
    process.execPath,
    [
      '--expose-gc',
      fileURLToPath(import.meta.url),
      '--child',
      step,
      '--bundle',
      bundle,
      '--mp',
      opt('mp', '12'),
      ...(opt('threads', '') ? ['--threads', opt('threads', '')] : []),
      '--json',
      tmp,
    ],
    { stdio: 'inherit' },
  );
  let row;
  try {
    row = JSON.parse(readFileSync(tmp, 'utf8'));
  } catch {
    failures.push(`${step}: exited ${r.signal ?? r.status} with no report`);
    continue;
  }
  rows.push(row);
  console.log(
    `${step.padEnd(28)} ${String(row.seconds).padStart(7)} s   peak ${String(row.peakMiB).padStart(5)} MiB   +${row.overBaseMiB} MiB (${row.bytesPerPixel} B/px)${row.threads ? `   ${row.threads} thread(s)` : ''}`,
  );
  if (row.peakMiB > rssLimit)
    failures.push(`${step} peaks at ${row.peakMiB} MiB, over ${rssLimit}`);
}
rmSync(tmp, { force: true });
console.log(
  failures.length ? `FAIL: ${failures.join('; ')}` : `OK (${rows[0]?.megapixels ?? 0} MP)`,
);
if (opt('json', ''))
  writeFileSync(
    opt('json', ''),
    JSON.stringify({ node: process.version, rows, failures }, null, 1) + '\n',
  );
process.exit(failures.length ? 1 : 0);
