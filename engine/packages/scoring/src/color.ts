// SPDX-License-Identifier: Apache-2.0 AND BSD-3-Clause
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (C) 2013, NVIDIA Corporation, all rights reserved.
// SPDX-FileCopyrightText: Copyright (C) 2014, Itseez Inc., all rights reserved.
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Ported from OpenCV 5.1.0: modules/imgproc/src/clahe.cpp. The notices are in engine/notices/texts/opencv.
//
// OpenCV's CLAHE on an 8-bit plane. The 8-bit LAB conversion around it is
// `pixels`' (`rgbToLab8`, `lab8ToRgb`).

import { roundHalfEven } from '@imageprep/pixels';

const clamp8 = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : v);

/**
 * OpenCV's `createCLAHE(clipLimit, (tiles, tiles)).apply(plane)`: per-tile histograms clipped and redistributed, a
 * look-up table per tile, bilinear blending between tile tables. When the grid does not divide either side, OpenCV pads
 * BOTH sides at the bottom and right with a reflected border (101) by `tiles - (side % tiles)`, so a side the grid
 * divides gains a whole tile of padding (checked against OpenCV 5.1 on a 320 x 213 plane).
 */
export function clahe(
  plane: Uint8Array,
  width: number,
  height: number,
  clipLimit: number,
  tiles: number,
): Uint8Array {
  const divides = width % tiles === 0 && height % tiles === 0;
  const padW = divides ? width : width + (tiles - (width % tiles));
  const padH = divides ? height : height + (tiles - (height % tiles));
  const tw = padW / tiles;
  const th = padH / tiles;
  const total = tw * th;
  let clip = 1;
  if (clipLimit > 0) clip = Math.max(Math.trunc((clipLimit * total) / 256), 1);
  const lutScale = 255 / total;
  const luts = new Uint8Array(tiles * tiles * 256);
  const sample = (x: number, y: number): number => {
    const xx = x < width ? x : 2 * (width - 1) - x;
    const yy = y < height ? y : 2 * (height - 1) - y;
    return plane[Math.max(0, yy) * width + Math.max(0, xx)] as number;
  };
  const hist = new Int32Array(256);
  for (let ty = 0; ty < tiles; ty++) {
    for (let tx = 0; tx < tiles; tx++) {
      hist.fill(0);
      for (let y = ty * th; y < (ty + 1) * th; y++) {
        for (let x = tx * tw; x < (tx + 1) * tw; x++) hist[sample(x, y)]!++;
      }
      let clipped = 0;
      for (let i = 0; i < 256; i++) {
        const h = hist[i] as number;
        if (h > clip) {
          clipped += h - clip;
          hist[i] = clip;
        }
      }
      const batch = Math.trunc(clipped / 256);
      let residual = clipped - batch * 256;
      for (let i = 0; i < 256; i++) hist[i] = (hist[i] as number) + batch;
      if (residual > 0) {
        const step = Math.max(Math.trunc(256 / residual), 1);
        for (let i = 0; i < 256 && residual > 0; i += step, residual--)
          hist[i] = (hist[i] as number) + 1;
      }
      let sum = 0;
      const base = (ty * tiles + tx) * 256;
      for (let i = 0; i < 256; i++) {
        sum += hist[i] as number;
        luts[base + i] = clamp8(roundHalfEven(sum * lutScale));
      }
    }
  }
  const out = new Uint8Array(width * height);
  const invTw = 1 / tw;
  const invTh = 1 / th;
  const tx1 = new Int32Array(width);
  const tx2 = new Int32Array(width);
  const xa = new Float64Array(width);
  for (let x = 0; x < width; x++) {
    const txf = x * invTw - 0.5;
    const t1 = Math.floor(txf);
    xa[x] = txf - t1;
    tx1[x] = Math.max(t1, 0);
    tx2[x] = Math.min(t1 + 1, tiles - 1);
  }
  for (let y = 0; y < height; y++) {
    const tyf = y * invTh - 0.5;
    const t1 = Math.floor(tyf);
    const ya = tyf - t1;
    const ty1 = Math.max(t1, 0);
    const ty2 = Math.min(t1 + 1, tiles - 1);
    for (let x = 0; x < width; x++) {
      const v = plane[y * width + x] as number;
      const a = xa[x] as number;
      const l11 = luts[(ty1 * tiles + (tx1[x] as number)) * 256 + v] as number;
      const l12 = luts[(ty1 * tiles + (tx2[x] as number)) * 256 + v] as number;
      const l21 = luts[(ty2 * tiles + (tx1[x] as number)) * 256 + v] as number;
      const l22 = luts[(ty2 * tiles + (tx2[x] as number)) * 256 + v] as number;
      const res = (l11 * (1 - a) + l12 * a) * (1 - ya) + (l21 * (1 - a) + l22 * a) * ya;
      out[y * width + x] = clamp8(roundHalfEven(res));
    }
  }
  return out;
}
