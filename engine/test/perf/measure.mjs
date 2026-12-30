// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// One run of the speed test in a process of its own (run.mjs starts it, with `--expose-gc`):
//
//   node --expose-gc measure.mjs --bundle <file> --from <runs file> --run <name> --json <report>
//       [--mp 50 | --width W --height H] [--rss-limit-mib 2560]
//
// The run works on a synthetic photo (gradients, edges and noise: the statistics the steps depend on). RSS is sampled every
// 20 ms by a thread of its own, so a synchronous loop in the main thread cannot hide a peak. Exit status 1 when the peak or the
// time is over its limit.

import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { makePhoto, sizeFor } from './photo.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const name = opt('run', '');
const rssLimit = Number(opt('rss-limit-mib', '2560'));
const lib = await import(pathToFileURL(opt('bundle', '')).href);
const { runs, seconds: limits = {} } = await import(pathToFileURL(opt('from', '')).href);

// ---- the RSS sampler ------------------------------------------------------------------------------------------------
const shared = new Float64Array(new SharedArrayBuffer(16));
const sampler = new Worker(
  `const { workerData } = require('node:worker_threads');
   const peak = workerData.peak;
   setInterval(() => { const r = process.memoryUsage.rss(); if (r > peak[0]) peak[0] = r; }, 20);`,
  { eval: true, workerData: { peak: shared } },
);
const MiB = 1024 * 1024;

// `--width` and `--height` measure an awkward size (a prime factor over 31 sends the FFT through Bluestein's chirp-z, much
// slower); the default is a camera's.
const [cameraWidth, cameraHeight] = sizeFor(Number(opt('mp', '50')));
const width = Number(opt('width', '0')) || cameraWidth;
const height = Number(opt('height', '0')) || cameraHeight;
const photo = makePhoto(width, height);

// what the run works on is made before the clock and the baseline start
const timed = await runs[name]({
  lib,
  photo,
  copy: () => ({ ...photo, data: Uint8Array.from(photo.data) }),
});
global.gc?.();
shared[0] = process.memoryUsage.rss();
const base = shared[0];
const started = performance.now();
const note = await timed();
const seconds = (performance.now() - started) / 1000;
const peak = Math.max(shared[0], process.memoryUsage.rss());

const report = {
  run: name,
  megapixels: Number(((width * height) / 1e6).toFixed(1)),
  seconds: Number(seconds.toFixed(1)),
  peakMiB: Math.round(peak / MiB),
  overBaseMiB: Math.round((peak - base) / MiB),
  bytesPerPixel: Number(((peak - base) / (width * height)).toFixed(1)),
  failures: [],
};
if (report.peakMiB > rssLimit)
  report.failures.push(`${name} peaks at ${report.peakMiB} MiB, over ${rssLimit}`);
if (seconds > (limits[name] ?? Infinity))
  report.failures.push(`${name} took ${report.seconds} s, over ${limits[name]}`);
writeFileSync(opt('json', ''), JSON.stringify(report) + '\n');
console.log(
  `${name.padEnd(26)} ${String(report.seconds).padStart(6)} s   peak ${report.peakMiB} MiB   ` +
    `+${report.overBaseMiB} MiB (${report.bytesPerPixel} B/px)${note ? `   ${note}` : ''}`,
);
await sampler.terminate();
process.exit(report.failures.length ? 1 : 0);
