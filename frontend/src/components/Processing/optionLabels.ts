// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import type { ResizeMode } from '@/types';

/** Short names of the resize modes, as a job's settings list them. */
export const RESIZE_MODE_NAMES: Record<ResizeMode, string> = {
  fit: 'Fit',
  fit_down: 'Fit, never enlarge',
  fill: 'Fill',
  exact: 'Exact',
  percent: 'Percent',
};

/**
 * A target size as the menus and run cards show it: `1280x720` with both sides, `1280w` with only a
 * width (a responsive breakpoint, whose height follows the source; the `srcset` descriptor's form),
 * `720h` with only a height, and null with neither.
 */
export function formatTargetSize(width: number | null, height: number | null): string | null {
  if (width && height) return `${width}x${height}`;
  if (width) return `${width}w`;
  if (height) return `${height}h`;
  return null;
}
