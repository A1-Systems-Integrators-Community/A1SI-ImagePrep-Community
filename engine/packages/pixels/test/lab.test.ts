// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The 8-bit LAB pair against OpenCV itself: `fixtures/lab-lattice.json` is OpenCV 5.1's COLOR_RGB2LAB and
// COLOR_LAB2RGB on a 17 x 17 x 17 lattice, frozen data. RGB to LAB is OpenCV's integer
// path, ported exactly; LAB to RGB is its float path with a table for the sRGB curve, which may differ by a level
// or two on a few channel values (measured over the full cube).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { lab8ToRgb, rgbToLab8 } from '../src/lab.js';

const lattice = JSON.parse(
  readFileSync(new URL('./fixtures/lab-lattice.json', import.meta.url), 'utf8'),
) as { opencv: string; steps: number[]; rgb_to_lab: string; lab_to_rgb: string };
const steps = lattice.steps;
const toLab = Buffer.from(lattice.rgb_to_lab, 'base64');
const toRgb = Buffer.from(lattice.lab_to_rgb, 'base64');

/** Each lattice point in the file's order (first axis major), with its byte offset. */
function* points(): Generator<[number, number, number, number]> {
  let at = 0;
  for (const x of steps)
    for (const y of steps) for (const z of steps) yield [x, y, z, (at += 3) - 3];
}

describe('the 8-bit LAB conversions against OpenCV on a lattice', () => {
  it('reads the reference data it was given', () => {
    expect(lattice.opencv).toMatch(/^5\.1\./);
    expect(steps).toEqual([...Array.from({ length: 16 }, (_, i) => i * 16), 255]);
    expect(toLab.length).toBe(17 ** 3 * 3);
    expect(toRgb.length).toBe(17 ** 3 * 3);
  });

  it('turns RGB into LAB exactly as OpenCV does', () => {
    const out = new Uint8Array(3);
    const wrong: string[] = [];
    for (const [r, g, b, at] of points()) {
      rgbToLab8(r, g, b, out);
      if (out[0] !== toLab[at] || out[1] !== toLab[at + 1] || out[2] !== toLab[at + 2]) {
        wrong.push(`${r},${g},${b}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('A-P02: turns LAB into RGB within two levels of OpenCV, on the measured number of values', () => {
    const out = new Uint8Array(3);
    let off = 0;
    let worst = 0;
    for (const [l, a, b, at] of points()) {
      lab8ToRgb(l, a, b, out);
      for (let c = 0; c < 3; c++) {
        const d = Math.abs(out[c]! - toRgb[at + c]!);
        if (d > 0) off++;
        worst = Math.max(worst, d);
      }
    }
    // measured on this lattice (2026-12-10, OpenCV 5.1.0): 382 of the 14,739 channel values differ (2.6%: the
    // lattice puts most of its points at large a and b, where the curve table's rounding shows), by 2 levels at most.
    // Pinned exactly, so a change to the port that moves either number is seen and reviewed.
    expect(worst).toBe(2);
    expect(off).toBe(382);
  });
});
