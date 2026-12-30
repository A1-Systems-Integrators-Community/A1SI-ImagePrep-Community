// SPDX-License-Identifier: Apache-2.0 AND MIT-CMU
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileCopyrightText: Copyright (c) 1997-2009 by Secret Labs AB.  All rights reserved.
// SPDX-FileCopyrightText: Copyright (c) 1995-2009 by Fredrik Lundh.
// SPDX-FileCopyrightText: Copyright © 1997-2011 by Secret Labs AB
// SPDX-FileCopyrightText: Copyright © 1995-2011 by Fredrik Lundh and contributors
// SPDX-FileCopyrightText: Copyright © 2010 by Jeffrey 'Alex' Clark and contributors
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The arbitrary rotation is ported from Pillow 13.0.0: src/PIL/Image.py (`rotate`) and src/libImaging/Geometry.c. The
// notices are in engine/notices/texts/pillow.
//
// Orientation: fixed rotations, flips, the EXIF orientation map (all exact, by index), and arbitrary rotation.
import type { Raster } from './types.js';
import { StepError } from './types.js';
import { bytes, chans, withData } from './raster.js';
import { checkOutputSize, rotatedSize } from './limits.js';

/** The exact flips and quarter turns. */
export type Transpose =
  | 'flip-lr'
  | 'flip-tb'
  | 'rotate-90' // counter-clockwise
  | 'rotate-180'
  | 'rotate-270' // counter-clockwise: 90 clockwise
  | 'transpose'
  | 'transverse';

/** What displaying each EXIF Orientation value takes (1 is upright). */
export const EXIF_TRANSPOSE: Readonly<Record<number, Transpose>> = {
  2: 'flip-lr',
  3: 'rotate-180',
  4: 'flip-tb',
  5: 'transpose',
  6: 'rotate-270',
  7: 'transverse',
  8: 'rotate-90',
};

export const ORIENTATION_TRANSFORMS: Readonly<Record<number, string>> = {
  2: 'mirror left-right',
  3: 'rotate 180',
  4: 'mirror top-bottom',
  5: 'transpose (mirror, rotate 90 counter-clockwise)',
  6: 'rotate 90 clockwise',
  7: 'transverse (mirror, rotate 90 clockwise)',
  8: 'rotate 90 counter-clockwise',
};

/** Transpose a raster (any channel count), losslessly. */
export function transpose(r: Raster, kind: Transpose): Raster {
  const { width: w, height: h, channels: c } = r;
  const src = bytes(r);
  const swap =
    kind === 'rotate-90' || kind === 'rotate-270' || kind === 'transpose' || kind === 'transverse';
  const ow = swap ? h : w;
  const oh = swap ? w : h;
  const out = new Uint8Array(ow * oh * c);
  for (let oy = 0; oy < oh; oy++) {
    for (let ox = 0; ox < ow; ox++) {
      let sx: number;
      let sy: number;
      switch (kind) {
        case 'flip-lr':
          sx = w - 1 - ox;
          sy = oy;
          break;
        case 'flip-tb':
          sx = ox;
          sy = h - 1 - oy;
          break;
        case 'rotate-180':
          sx = w - 1 - ox;
          sy = h - 1 - oy;
          break;
        case 'transpose':
          sx = oy;
          sy = ox;
          break;
        case 'rotate-90':
          sx = w - 1 - oy;
          sy = ox;
          break;
        case 'rotate-270':
          sx = oy;
          sy = h - 1 - ox;
          break;
        default: // transverse
          sx = w - 1 - oy;
          sy = h - 1 - ox;
      }
      let si = (sy * w + sx) * c;
      let di = (oy * ow + ox) * c;
      for (let k = 0; k < c; k++) out[di++] = src[si++]!;
    }
  }
  return withData(r, ow, oh, c as 3 | 4, out);
}

/** `rotate_fixed`: 90, 180 or 270 degrees counter-clockwise. */
export function rotateFixed(r: Raster, angle: number): Raster {
  if (angle === 90) return transpose(r, 'rotate-90');
  if (angle === 180) return transpose(r, 'rotate-180');
  if (angle === 270) return transpose(r, 'rotate-270');
  throw new StepError(`Fixed rotation angle must be 90, 180, or 270 — got ${angle}`);
}

export const flipHorizontal = (r: Raster): Raster => transpose(r, 'flip-lr');
export const flipVertical = (r: Raster): Raster => transpose(r, 'flip-tb');

/** Turn a raster upright for an EXIF Orientation (2 to 8); 1 and anything else leave it as it is. */
export function applyExifOrientation(r: Raster, orientation: number): Raster {
  const kind = EXIF_TRANSPOSE[orientation];
  return kind ? transpose(r, kind) : r;
}

/** An EXIF Orientation read as a number: 1 to 8, else 1. */
export function validOrientation(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 8
    ? value
    : 1;
}

/**
 * Canvas and matrix of a rotation (after Pillow's `Image.rotate`): the map from output pixel centers to source ones.
 */
export function rotationMatrix(
  width: number,
  height: number,
  angle: number,
  expand: boolean,
): { size: [number, number]; m: [number, number, number, number, number, number] } {
  const round15 = (v: number) => Math.round(v * 1e15) / 1e15;
  const a = -(angle * Math.PI) / 180;
  const m: [number, number, number, number, number, number] = [
    round15(Math.cos(a)),
    round15(Math.sin(a)),
    0,
    round15(-Math.sin(a)),
    round15(Math.cos(a)),
    0,
  ];
  const t = (x: number, y: number): [number, number] => [
    m[0] * x + m[1] * y + m[2],
    m[3] * x + m[4] * y + m[5],
  ];
  const cx = width / 2;
  const cy = height / 2;
  [m[2], m[5]] = t(-cx, -cy);
  m[2] += cx;
  m[5] += cy;
  let w = width;
  let h = height;
  if (expand) {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const [x, y] of [
      [0, 0],
      [width, 0],
      [width, height],
      [0, height],
    ] as const) {
      const [tx, ty] = t(x, y);
      xs.push(tx);
      ys.push(ty);
    }
    const nw = Math.ceil(Math.max(...xs)) - Math.floor(Math.min(...xs));
    const nh = Math.ceil(Math.max(...ys)) - Math.floor(Math.min(...ys));
    [m[2], m[5]] = t(-(nw - width) / 2, -(nh - height) / 2);
    w = nw;
    h = nh;
  }
  return { size: [w, h], m };
}

/**
 * `rotate_arbitrary`: counter-clockwise by `angle` degrees with a bicubic affine transform (Pillow's), the exposed
 * corners filled with `fill` (an RGBA source gets an opaque fill). With `expand` the canvas is checked against the
 * limits first. Multiples of 90 turn exactly.
 */
export function rotateArbitrary(
  r: Raster,
  angleDeg: number,
  expand = true,
  fill: readonly number[] | null = null,
  signal?: AbortSignal,
): Raster {
  const angle = ((angleDeg % 360) + 360) % 360;
  if (expand) {
    const [w, h] = rotatedSize(r.width, r.height, angleDeg);
    checkOutputSize(w, h, `Rotating a ${r.width}x${r.height} image by ${angleDeg} degrees`);
  }
  if (angle === 0) return r;
  if (angle === 180) return transpose(r, 'rotate-180');
  if ((angle === 90 || angle === 270) && (expand || r.width === r.height)) {
    return transpose(r, angle === 90 ? 'rotate-90' : 'rotate-270');
  }
  const c = r.channels;
  const f = fill && fill.length >= 3 ? fill : [0, 0, 0];
  const pixel = [f[0]!, f[1]!, f[2]!, f.length > 3 ? f[3]! : 255].slice(0, c);
  const { size, m } = rotationMatrix(r.width, r.height, angle, expand);
  const [w, h] = size;
  const src = bytes(r);
  const out = new Uint8Array(w * h * c);
  const sw = r.width;
  const sh = r.height;
  const px = (x: number, y: number, k: number) =>
    src[(Math.min(sh - 1, Math.max(0, y)) * sw + Math.min(sw - 1, Math.max(0, x))) * c + k]!;
  const cubic = (v1: number, v2: number, v3: number, v4: number, d: number) =>
    v2 +
    0.5 * d * (v3 - v1 + d * (2 * v1 - 5 * v2 + 4 * v3 - v4 + d * (-v1 + 3 * v2 - 3 * v3 + v4)));
  for (let y = 0; y < h; y++) {
    if ((y & 255) === 0 && signal?.aborted) throw new StepError('The job was canceled.');
    for (let x = 0; x < w; x++) {
      const xo = x + 0.5;
      const yo = y + 0.5;
      const xin0 = m[0] * xo + m[1] * yo + m[2];
      const yin0 = m[3] * xo + m[4] * yo + m[5];
      const o = (y * w + x) * c;
      if (xin0 < 0 || xin0 >= sw || yin0 < 0 || yin0 >= sh) {
        for (let k = 0; k < c; k++) out[o + k] = pixel[k]!;
        continue;
      }
      const xin = xin0 - 0.5;
      const yin = yin0 - 0.5;
      const ix = Math.floor(xin);
      const iy = Math.floor(yin);
      const dx = xin - ix;
      const dy = yin - iy;
      for (let k = 0; k < c; k++) {
        const rows: number[] = [];
        for (let j = -1; j <= 2; j++) {
          rows.push(
            cubic(
              px(ix - 1, iy + j, k),
              px(ix, iy + j, k),
              px(ix + 1, iy + j, k),
              px(ix + 2, iy + j, k),
              dx,
            ),
          );
        }
        const v = cubic(rows[0]!, rows[1]!, rows[2]!, rows[3]!, dy);
        out[o + k] = v <= 0 ? 0 : v >= 255 ? 255 : Math.floor(v + 0.5);
      }
    }
  }
  return withData(r, w, h, chans(r), out);
}
