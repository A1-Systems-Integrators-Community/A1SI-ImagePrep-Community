// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What the smoke test runs with the PACKAGED Node, from inside the package: the natives, the upload probe and an
// upscale, through the real host code. Prints one JSON line per result and exits 1 if any failed. Bundled by
// `package-smoke.mjs` into `dist/` for the run (so the bundle's natives are the package's own `node_modules`), and removed
// after. Needs `--fixtures <dir> --work <dir>`.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { makeRaster } from '@imageprep/pixels';
import { builtinWorkerEntry, probeFile } from '@imageprep/procs';
import { isPinnedModel, MODEL_FILE, runUpscale } from '@imageprep/upscale';
import { finish, flag, job, need } from './job.mjs';

const dist = path.dirname(fileURLToPath(import.meta.url));
const nodeModules = path.join(dist, '..', 'node_modules');
const fixtures = flag('fixtures');
const work = flag('work');
const MiB = 2 ** 20;

await job('natives load', async () => {
  const ort = await import('onnxruntime-node');
  const sqlite = await import('node:sqlite');
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#808080' } })
    .png()
    .toBuffer();
  need(typeof sqlite.DatabaseSync === 'function', 'node:sqlite is missing');
  need(typeof ort.InferenceSession.create === 'function', 'onnxruntime-node did not load');
  return { node: process.version, vips: sharp.versions.vips, png: png.length };
});

await job('upload probe (parse worker)', async () => {
  const header = await probeFile(path.join(fixtures, 'test-photo.jpg'), {
    entry: builtinWorkerEntry('parse', dist),
    tempRoot: work,
  });
  need(header.width > 0 && header.height > 0, 'no dimensions');
  return { width: header.width, height: header.height };
});

await job('upscale job: Real-ESRGAN model on ONNX Runtime', async () => {
  const model = path.join(dist, 'models', MODEL_FILE);
  need(isPinnedModel(model), 'the packaged model is not the pinned one');
  const data = new Uint8Array(24 * 24 * 3).map((_, i) => (i * 37) % 251);
  const out = await runUpscale(makeRaster(24, 24, 3, 'srgb', data), 4, {
    entry: path.join(dist, 'workers', 'upscale-upscale.mjs'),
    tempRoot: work,
    readPaths: [nodeModules],
    modelFile: model,
    accelerator: null,
    threads: 2,
    deadlineMs: 180_000,
    memoryBytes: 2048 * MiB,
  });
  need(out.raster.width === 96 && out.raster.height === 96, 'not x4');
  need(out.params.backend === 'realesrgan', `backend ${out.params.backend}`);
  return { provider: out.params.provider, tiles: out.params.tiles };
});

finish();
