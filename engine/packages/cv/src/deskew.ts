// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// `deskew`: Canny (50, 150), `HoughLinesP` (1 px, 1 degree, 80 votes, 100 px long, gaps of 10),
// the median of the segments' angles folded into [-45, 45], and a bicubic rotation by it with the canvas
// expanded (white corners, transparent on RGBA). Tilts over 15 degrees or under 0.1 are left alone.
import { checkOutputSize, rotateArbitrary, rotatedSize, type Raster } from '@imageprep/pixels';
import { canny } from '@imageprep/scoring';
import { houghLinesP } from './hough.js';
import { grayPlane, samples } from './planes.js';

/** The median: the middle value, or the mean of the two middle ones. */
export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** The tilt deskew would correct, in degrees (counter-clockwise positive), or null when it leaves the image. */
export function skewAngle(r: Raster, maxAngle = 15, signal?: AbortSignal): number | null {
  const src = samples(r);
  const w = r.width;
  const h = r.height;
  const edges = canny(grayPlane(src, w * h, r.channels), w, h, 50, 150);
  const lines = houghLinesP(edges, w, h, {
    rho: 1,
    theta: Math.PI / 180,
    threshold: 80,
    minLineLength: 100,
    maxLineGap: 10,
    signal,
  });
  const angles: number[] = [];
  for (const [x1, y1, x2, y2] of lines) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    if (Math.abs(dx) < 1) continue;
    let angle = Math.atan2(dy, dx) * (180 / Math.PI);
    if (angle > 45) angle -= 90;
    else if (angle < -45) angle += 90;
    angles.push(angle);
  }
  if (!angles.length) return null;
  const m = median(angles);
  if (Math.abs(m) > maxAngle || Math.abs(m) < 0.1) return null;
  return m;
}

/** `deskew`: the image turned by its median line angle, or the image itself. */
export function deskew(r: Raster, signal?: AbortSignal): Raster {
  const angle = skewAngle(r, 15, signal);
  if (angle === null) return r;
  const [w, h] = rotatedSize(r.width, r.height, angle);
  checkOutputSize(w, h, `Deskewing a ${r.width}x${r.height} image by ${angle.toFixed(1)} degrees`);
  const fill = r.channels === 4 ? [255, 255, 255, 0] : [255, 255, 255];
  return rotateArbitrary(r, angle, true, fill, signal);
}
