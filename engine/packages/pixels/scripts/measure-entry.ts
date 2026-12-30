// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { readFileSync } from 'node:fs';
import { decode, decodeResized, resize, thumbnailsFromFile } from '../src/index.js';

const [mode, file, space = 'srgb'] = process.argv.slice(2) as [string, string, string?];
const input = new Uint8Array(readFileSync(file));
const t0 = performance.now();
let info: string;
if (mode === 'fused') {
  const d = await decodeResized(input, space as 'srgb', { width: 1200, mode: 'fit' });
  info = `${d.raster.width}x${d.raster.height} fused=${d.fused}`;
} else if (mode === 'two-step') {
  const d = await decode(input, space as 'srgb');
  const r = await resize(d.raster, { width: 1200, mode: 'fit' });
  info = `${r.raster.width}x${r.raster.height}`;
} else if (mode === 'decode') {
  const d = await decode(input, space as 'srgb');
  info = `${d.raster.width}x${d.raster.height}`;
} else {
  const t = await thumbnailsFromFile(input);
  info = t.map((x) => `${x.width}x${x.height}`).join(',');
}
process.stdout.write(`${mode} ${space} ${info} ${Math.round(performance.now() - t0)} ms\n`);
