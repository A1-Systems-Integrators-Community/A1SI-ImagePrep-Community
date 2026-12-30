// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Upload safety limits and refusals: file size, dimensions and pixels. The header read itself is
// the probe's (a worker child, `procs`); these are the numbers and the answers.

export interface Limits {
  /** IMAGE_MAX_PIXELS */
  maxPixels: number;
  /** IMAGE_MAX_DIMENSION */
  maxDimension: number;
  /** IMAGE_MAX_FILE_SIZE */
  maxFileSize: number;
  /** SYNC_SCORE_MAX_PIXELS */
  syncScoreMaxPixels: number;
}

export const DEFAULT_LIMITS: Limits = {
  maxPixels: 50_000_000,
  maxDimension: 10_000,
  maxFileSize: 50 * 1024 * 1024,
  syncScoreMaxPixels: 50_000_000,
};

/** The most an output of the largest accepted picture can weigh: eight bytes a pixel (a lossless 16-bit RGBA) and a
 *  megabyte of metadata, never past 1 GiB (`tasks`' `outputCapBytes`, which a test holds equal). */
export const outputCapBytes = (limits: Limits): number =>
  Math.min(1024 ** 3, limits.maxPixels * 8 + 1024 ** 2);

/** ImageSafetyError: a refusal with a fixed `code` for the answer. */
export class ImageSafetyError extends Error {
  constructor(
    readonly code: string,
    readonly detail: string,
  ) {
    super(detail);
    this.name = 'ImageSafetyError';
  }
}

const thousands = (n: number): string => n.toLocaleString('en-US');

export function validateImageDimensions(width: number, height: number, limits: Limits): void {
  if (width <= 0 || height <= 0) {
    throw new ImageSafetyError('invalid_dimensions', 'Image dimensions must be positive.');
  }
  if (width > limits.maxDimension || height > limits.maxDimension) {
    throw new ImageSafetyError(
      'dimension_too_large',
      `Image dimensions ${width}x${height} exceed the maximum allowed dimension of ${limits.maxDimension}px.`,
    );
  }
  const total = width * height;
  if (total > limits.maxPixels) {
    throw new ImageSafetyError(
      'too_many_pixels',
      `Image has ${thousands(total)} pixels (${width}x${height}), which exceeds the maximum of ${thousands(limits.maxPixels)} pixels.`,
    );
  }
}

/** `value` with `digits` decimals, round half to even on the value. */
export function formatFixed(value: number, digits: number): string {
  const scaled = value * 10 ** digits;
  const floor = Math.floor(scaled);
  const diff = scaled - floor;
  const rounded = diff === 0.5 ? (floor % 2 === 0 ? floor : floor + 1) : Math.round(scaled);
  return (rounded / 10 ** digits).toFixed(digits);
}

export function validateFileSize(size: number, maxSize: number): void {
  if (size > maxSize) {
    const maxMb = maxSize / (1024 * 1024);
    const fileMb = size / (1024 * 1024);
    throw new ImageSafetyError(
      'file_too_large',
      `File size ${formatFixed(fileMb, 1)}MB exceeds the maximum allowed size of ${formatFixed(maxMb, 0)}MB.`,
    );
  }
}
