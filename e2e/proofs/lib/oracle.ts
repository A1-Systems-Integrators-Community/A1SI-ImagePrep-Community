// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * What the sizes of a job's outputs must be, worked out from the options and the source's size alone, from the
 * documented arithmetic (docs/reference/processing.md, "Step order") and written here independently of the
 * engine's code: a second implementation to check the first against. Returns null for any option set whose geometry
 * is not a function of the source's size (an arbitrary rotation with expansion, deskew, trimming, lens distortion).
 */
import type { Json } from './api';

/** Round to an integer: halves go to the even number. */
export function roundHalfEven(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

export interface Size {
  width: number;
  height: number;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v !== 0 ? v : null);

export function resizeDims(src: Size, o: Json): Size {
  const mode = typeof o.resize_mode === 'string' && o.resize_mode ? o.resize_mode : 'fit';
  let width = num(o.target_width) ?? 0;
  let height = num(o.target_height) ?? 0;
  if (mode === 'percent') {
    const scale = width / 100;
    return { width: Math.max(1, roundHalfEven(src.width * scale)), height: Math.max(1, roundHalfEven(src.height * scale)) };
  }
  if (!width && !height) return src;
  const oneSide = !width || !height;
  if (!width) width = Math.max(1, roundHalfEven(src.width * (height / src.height)));
  if (!height) height = Math.max(1, roundHalfEven(src.height * (width / src.width)));
  if (mode === 'fit' || mode === 'fit_down') {
    let w: number;
    let h: number;
    if (oneSide) [w, h] = [width, height];
    else {
      const ratio = Math.min(width / src.width, height / src.height);
      w = Math.max(1, roundHalfEven(src.width * ratio));
      h = Math.max(1, roundHalfEven(src.height * ratio));
    }
    if (mode === 'fit_down' && w >= src.width && h >= src.height) return src;
    return { width: w, height: h };
  }
  if (mode === 'fill' || mode === 'exact') return { width, height };
  return src;
}

export function cropDims(src: Size, ratio: string): Size {
  const [rw, rh] = ratio.split(':').map(Number) as [number, number];
  const target = rw / rh;
  let cropW: number;
  let cropH: number;
  if (src.width / src.height > target) {
    cropH = src.height;
    cropW = Math.max(1, roundHalfEven(src.height * target));
  } else {
    cropW = src.width;
    cropH = Math.max(1, roundHalfEven(src.width / target));
  }
  return { width: Math.min(cropW, src.width), height: Math.min(cropH, src.height) };
}

export function padDims(src: Size, ratio: string): Size {
  const [rw, rh] = ratio.split(':').map(Number) as [number, number];
  const target = rw / rh;
  const srcRatio = src.width / src.height;
  if (Math.abs(srcRatio - target) < 0.01) return src;
  if (srcRatio > target) return { width: src.width, height: Math.trunc(src.width / target) };
  return { width: Math.trunc(src.height * target), height: src.height };
}

/** The size the output must have, or null when the options make it unpredictable. */
export function expectedDims(upright: Size, o: Json): Size | null {
  if (num(o.rotation_angle) && o.rotation_expand !== false) return null;
  if (o.deskew === true || o.auto_trim === true || o.content_dewarp === true || o.lens_distortion_correction === true) return null;
  let size = { ...upright };
  const turn = typeof o.rotation_fixed === 'string' ? o.rotation_fixed : '';
  if (turn === '90' || turn === '270') size = { width: size.height, height: size.width };
  if (o.crop_mode === 'aspect_ratio' && typeof o.crop_aspect_ratio === 'string' && o.crop_aspect_ratio) size = cropDims(size, o.crop_aspect_ratio);
  size = resizeDims(size, o);
  const scale = num(o.upscale_scale);
  if (scale === 2 || scale === 3 || scale === 4) size = { width: size.width * scale, height: size.height * scale };
  if (o.circle_crop === true) {
    const side = Math.min(size.width, size.height);
    size = { width: side, height: side };
  }
  const border = num(o.border_width);
  if (border && border > 0) size = { width: size.width + 2 * border, height: size.height + 2 * border };
  if (typeof o.aspect_ratio_pad === 'string' && o.aspect_ratio_pad) size = padDims(size, o.aspect_ratio_pad);
  return size;
}
