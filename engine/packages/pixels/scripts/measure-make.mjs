// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Makes the 48 MP inputs (8000 x 6000) in the scratch folder and bundles the measurement entry.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2];
mkdirSync(out, { recursive: true });
buildSync({
  entryPoints: [path.join(here, 'measure-entry.ts')],
  outfile: path.join(here, 'measure-entry.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  external: ['sharp'],
  logLevel: 'silent',
});
sharp.cache(false);
sharp.concurrency(2);
const base = () =>
  sharp({
    create: {
      width: 8000,
      height: 6000,
      channels: 3,
      noise: { type: 'gaussian', mean: 128, sigma: 40 },
    },
  });
await base().blur(3).jpeg({ quality: 90 }).toFile(path.join(out, 'photo48.jpg'));
console.log('photo48.jpg');
await sharp(path.join(out, 'photo48.jpg'), { limitInputPixels: false })
  .withMetadata({ orientation: 6 })
  .jpeg({ quality: 90 })
  .toFile(path.join(out, 'photo48_o6.jpg'));
console.log('photo48_o6.jpg');
await sharp(path.join(out, 'photo48.jpg'), { limitInputPixels: false })
  .withIccProfile('p3')
  .jpeg({ quality: 90 })
  .toFile(path.join(out, 'photo48_p3.jpg'));
console.log('photo48_p3.jpg');
