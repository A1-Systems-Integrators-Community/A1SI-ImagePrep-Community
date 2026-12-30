// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import type { ProcessingOptions } from '@/types';

interface Size {
  width: number;
  height: number;
}
type Options = Pick<ProcessingOptions, 'resize_mode' | 'target_width' | 'target_height'>;

const round = (value: number) => Math.max(1, Math.round(value));

/**
 * The size the upscale step receives for an image of this size: the job's resize first
 * (`engine/packages/pixels/src/resize.ts`, same rounding). An aspect-ratio crop, which only shrinks it, is not counted,
 * so this is the largest the input can be.
 */
export function sizeAfterResize(source: Size, options: Options): Size {
  const { resize_mode: mode, target_width: w, target_height: h } = options;
  if (mode === 'percent') {
    if (!w) return source;
    return { width: round(source.width * (w / 100)), height: round(source.height * (w / 100)) };
  }
  if (!w && !h) return source;
  const width = w ?? round(source.width * ((h ?? 1) / source.height));
  const height = h ?? round(source.height * ((w ?? 1) / source.width));
  if (mode === 'exact' || mode === 'fill') return { width, height };
  let next: Size = { width, height };
  if (w && h) {
    const ratio = Math.min(w / source.width, h / source.height);
    next = { width: round(source.width * ratio), height: round(source.height * ratio) };
  }
  if (mode === 'fit_down' && next.width >= source.width && next.height >= source.height) {
    return source;
  }
  return next;
}

/** The input of the largest upscale among these images (those without a size yet are left out), or null. */
export function largestUpscaleInput(
  images: { width: number | null; height: number | null }[],
  options: Options,
): Size | null {
  let best: Size | null = null;
  for (const image of images) {
    if (!image.width || !image.height) continue;
    const size = sizeAfterResize({ width: image.width, height: image.height }, options);
    if (!best || size.width * size.height > best.width * best.height) best = size;
  }
  return best;
}
