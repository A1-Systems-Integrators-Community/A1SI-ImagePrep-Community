// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * Pre-admission: numbers from a header probe in, a refusal out, before any decode. Pure
 * functions with no dependency on a decoder: `pixels.probe` (or this package's `probeHeader`) supplies the numbers,
 * the caller supplies the limits.
 *
 * The refusal codes are part of the API contract.
 */
import { checkLimit } from './limits.js';

export type AdmissionCode =
  | 'file_too_large'
  | 'dimension_too_large'
  | 'too_many_pixels'
  | 'invalid_dimensions'
  | 'too_much_memory'
  | 'unreadable_image';

export class Refusal extends Error {
  constructor(
    readonly code: AdmissionCode,
    message: string,
  ) {
    super(message);
  }
}

export interface ImageLimits {
  maxFileBytes: number;
  maxPixels: number;
  maxDimension: number;
}

/** The default image limits. */
export const DEFAULT_IMAGE_LIMITS: ImageLimits = {
  maxFileBytes: 50 * 1024 * 1024,
  maxPixels: 50_000_000,
  maxDimension: 10_000,
};

export function admitFileSize(bytes: number, maxFileBytes: number): void {
  // A NaN or missing limit would let everything through (`x > NaN` is false): a TypeError before any comparison.
  checkLimit('maxFileBytes', maxFileBytes);
  // A size that is not a number is refused, never admitted (`NaN > limit` is false too).
  if (!(bytes >= 0 && bytes <= maxFileBytes)) {
    throw new Refusal(
      'file_too_large',
      `File is ${bytes} bytes; the limit is ${maxFileBytes} bytes.`,
    );
  }
}

/** Dimensions from a header: positive integers, each side and the product within the limits. */
export function admitDimensions(
  width: number,
  height: number,
  limits: Pick<ImageLimits, 'maxPixels' | 'maxDimension'>,
): void {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
    throw new Refusal('invalid_dimensions', 'The image has invalid dimensions.');
  }
  if (width > limits.maxDimension || height > limits.maxDimension) {
    throw new Refusal(
      'dimension_too_large',
      `Image is ${width}x${height}; a side may be at most ${limits.maxDimension}.`,
    );
  }
  // width * height is exact below 2^53 (each side is under the dimension limit by now, in any sane setting).
  if (width * height > limits.maxPixels) {
    throw new Refusal(
      'too_many_pixels',
      `Image has ${width * height} pixels; the limit is ${limits.maxPixels}.`,
    );
  }
}

/**
 * Bytes per pixel a step chain needs at its peak, from the measured figures: the raster itself (channels x depth), a
 * working copy per extra buffer. `buffers` is how many full-size buffers the chain holds at once (the caller knows its
 * steps: 1 for a streaming resize, 2 for a copy).
 */
export function estimatePeakBytes(
  width: number,
  height: number,
  bytesPerPixel: number,
  buffers = 1,
): number {
  return Math.ceil(width * height * bytesPerPixel * buffers);
}

/** Refuses a run whose estimated peak does not fit the worker's memory budget (`too_much_memory`). */
export function admitMemory(estimateBytes: number, memoryBytes: number): void {
  if (estimateBytes > memoryBytes) {
    throw new Refusal(
      'too_much_memory',
      `The work needs about ${Math.ceil(estimateBytes / 2 ** 20)} MiB; the limit is ${Math.floor(memoryBytes / 2 ** 20)} MiB.`,
    );
  }
}
