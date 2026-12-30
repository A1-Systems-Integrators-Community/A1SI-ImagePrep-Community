// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect } from 'vitest';
import { largestUpscaleInput, sizeAfterResize } from '../upscaleInput';
import { upscaleFallbackNote } from '../upscaleHistory';
import { formatDuration } from '../format';

const src = { width: 2000, height: 1000 };

describe('sizeAfterResize (mirrors engine/packages/pixels/src/resize.ts)', () => {
  it.each([
    ['no target', { resize_mode: 'fit', target_width: null, target_height: null }, src],
    [
      'fit in a box',
      { resize_mode: 'fit', target_width: 512, target_height: 512 },
      { width: 512, height: 256 },
    ],
    [
      'fit with a width only',
      { resize_mode: 'fit', target_width: 500, target_height: null },
      { width: 500, height: 250 },
    ],
    [
      'fit with a height only',
      { resize_mode: 'fit', target_width: null, target_height: 100 },
      { width: 200, height: 100 },
    ],
    [
      'fit_down never enlarges',
      { resize_mode: 'fit_down', target_width: 4000, target_height: 4000 },
      src,
    ],
    [
      'fit_down shrinks',
      { resize_mode: 'fit_down', target_width: 1000, target_height: 1000 },
      { width: 1000, height: 500 },
    ],
    [
      'exact',
      { resize_mode: 'exact', target_width: 300, target_height: 300 },
      { width: 300, height: 300 },
    ],
    [
      'fill',
      { resize_mode: 'fill', target_width: 300, target_height: 200 },
      { width: 300, height: 200 },
    ],
    [
      'percent',
      { resize_mode: 'percent', target_width: 50, target_height: null },
      { width: 1000, height: 500 },
    ],
    [
      'percent without a value',
      { resize_mode: 'percent', target_width: null, target_height: null },
      src,
    ],
  ] as const)('%s', (_name, options, expected) => {
    expect(sizeAfterResize(src, options)).toEqual(expected);
  });
});

describe('largestUpscaleInput', () => {
  const options = { resize_mode: 'fit', target_width: null, target_height: null } as const;
  it('takes the image with the most pixels and skips those without a size', () => {
    expect(
      largestUpscaleInput(
        [
          { width: null, height: null },
          { width: 100, height: 100 },
          { width: 300, height: 200 },
        ],
        options,
      ),
    ).toEqual({ width: 300, height: 200 });
  });
  it('is null when no image has a size', () => {
    expect(largestUpscaleInput([{ width: null, height: null }], options)).toBeNull();
    expect(largestUpscaleInput([], options)).toBeNull();
  });
});

describe('upscaleFallbackNote', () => {
  it('gives the recorded reason, or words for the code', () => {
    expect(upscaleFallbackNote({ backend: 'lanczos', reason: 'Too big.' })).toBe(
      'Enlarged with Lanczos instead of the AI upscaler: Too big.',
    );
    expect(upscaleFallbackNote({ backend: 'lanczos', reason: 'Too big ' })).toMatch(/Too big\.$/);
    expect(upscaleFallbackNote({ backend: 'lanczos', reason: 'Too big..' })).toMatch(/Too big\.$/);
    expect(upscaleFallbackNote({ backend: 'lanczos', reason_code: 'model_missing' })).toContain(
      'not installed',
    );
    expect(upscaleFallbackNote({ backend: 'lanczos' })).toContain('could not be used');
  });
  it('is null for the model, other steps and nothing', () => {
    expect(upscaleFallbackNote({ backend: 'realesrgan' })).toBeNull();
    expect(upscaleFallbackNote({ scale: 2 })).toBeNull();
    expect(upscaleFallbackNote(null)).toBeNull();
  });
});

describe('formatDuration', () => {
  it.each([
    [0, '0 s'],
    [45, '45 s'],
    [150, '3 min'],
    [3600, '1 h'],
    [3900, '1 h 5 min'],
  ])('%s s is %s', (seconds, text) => {
    expect(formatDuration(seconds)).toBe(text);
  });
});
