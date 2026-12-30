// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Fixtures for the upscale tests: the reference images, the small seeded
// network built into an ONNX file, the real model (`make engine-model`), and stand-in tile runners.
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareRasters, decodeImage } from '@imageprep/testkit';
import * as ortModule from 'onnxruntime-node';
import { buildRrdbnetOnnx, type RrdbnetShape } from '../src/onnx.js';
import { readCheckpoint } from '../src/pth.js';
import type { OrtLike } from '../src/session.js';
import type { TileRunner } from '../src/tiles.js';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const fixtures = path.join(here, 'fixtures');
export const repoRoot = path.resolve(here, '../../../..');
export const ort = ortModule as unknown as OrtLike;

export interface Reference {
  tiny: { num_feat: number; num_grow_ch: number; num_block: number };
  cases: Record<string, Record<string, unknown>>;
}
export const reference = JSON.parse(
  readFileSync(path.join(fixtures, 'reference.json'), 'utf8'),
) as Reference;

export const TINY: RrdbnetShape = {
  numFeat: reference.tiny.num_feat,
  numGrow: reference.tiny.num_grow_ch,
  numBlock: reference.tiny.num_block,
};

/** Interleaved 8-bit pixels of a fixture PNG, with 3 or 4 channels. */
export function pixels(
  name: string,
  channels: 3 | 4,
): { width: number; height: number; data: Uint8Array } {
  const r = decodeImage(new Uint8Array(readFileSync(path.join(fixtures, `${name}.png`))));
  if (channels === 4) return { width: r.width, height: r.height, data: new Uint8Array(r.data) };
  const data = new Uint8Array(r.width * r.height * 3);
  for (let i = 0, j = 0; i < data.length; i += 3, j += 4) {
    data[i] = r.data[j]!;
    data[i + 1] = r.data[j + 1]!;
    data[i + 2] = r.data[j + 2]!;
  }
  return { width: r.width, height: r.height, data };
}

/** As testkit's RGBA raster. */
export function rgba(width: number, height: number, data: Uint8Array, channels: 3 | 4) {
  if (channels === 4) return { width, height, data };
  const out = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; j < out.length; i += 3, j += 4) {
    out[j] = data[i]!;
    out[j + 1] = data[i + 1]!;
    out[j + 2] = data[i + 2]!;
    out[j + 3] = 255;
  }
  return { width, height, data: out };
}

/** The level differences of an output against a reference PNG. */
export function against(
  name: string,
  width: number,
  height: number,
  data: Uint8Array,
  channels: 3 | 4,
) {
  const expected = decodeImage(new Uint8Array(readFileSync(path.join(fixtures, `${name}.png`))));
  return compareRasters(rgba(width, height, data, channels), expected);
}

export const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** The small seeded network as an ONNX file in a fresh folder. */
export function tinyModel(): { dir: string; file: string; sha256: string; bytes: Uint8Array } {
  const bytes = buildRrdbnetOnnx(
    readCheckpoint(new Uint8Array(readFileSync(path.join(fixtures, 'tiny.pth')))),
    TINY,
  );
  const dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-upscale-model-'));
  const file = path.join(dir, 'tiny.onnx');
  writeFileSync(file, bytes);
  return { dir, file, sha256: sha256(bytes), bytes };
}

/**
 * The real model, which `make engine-model` builds (CI builds it before the tests). Absent is a failure, not a skip:
 * the CPU-within-one-level check is this package's first "done when".
 */
export function realModelFile(): string {
  const file =
    process.env['IMAGEPREP_UPSCALE_MODEL'] ??
    path.join(repoRoot, 'models', 'realesrgan-x4plus.onnx');
  if (!existsSync(file)) {
    throw new Error(
      `${file} is missing: run \`make engine-model\` (node engine/tools/upscale-model.mjs)`,
    );
  }
  return file;
}

/** A stand-in network: nearest-neighbour x4 (`NearestX4`), so stitched tiles can be checked exactly. */
export const nearestX4: TileRunner = async (data, h, w) => {
  const out = new Float32Array(3 * h * 4 * w * 4);
  const ow = w * 4;
  const plane = h * w;
  const oplane = plane * 16;
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < h * 4; y++) {
      for (let x = 0; x < ow; x++) {
        out[c * oplane + y * ow + x] = data[c * plane + (y >> 2) * w + (x >> 2)]!;
      }
    }
  }
  return out;
};

/** Seeded noise (a small LCG: the same bytes on every OS). */
export function noise(width: number, height: number, channels: 3 | 4, seed = 1): Uint8Array {
  const out = new Uint8Array(width * height * channels);
  let s = seed >>> 0;
  for (let i = 0; i < out.length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    out[i] = s >>> 24;
  }
  return out;
}
