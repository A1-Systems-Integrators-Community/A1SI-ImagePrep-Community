// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  alreadyIn,
  buildProfile,
  fromSrgb,
  iccDescription,
  jobColourSpace,
  profileBytes,
  profilePath,
  srgbToSpace,
} from '../src/colour.js';
import { makeRaster } from '../src/raster.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/icc/${name}`, import.meta.url));

describe('the bundled wide-gamut profiles', () => {
  it('are built byte for byte equal to the committed files', () => {
    expect(Buffer.compare(buildProfile('display_p3'), fixture('display-p3.icc'))).toBe(0);
    expect(
      Buffer.compare(buildProfile('adobe_rgb'), fixture('adobe-rgb-1998-compatible.icc')),
    ).toBe(0);
  });

  it('has none for sRGB and caches the others', () => {
    expect(profileBytes('srgb')).toBeNull();
    expect(profileBytes('display_p3')).toBe(profileBytes('display_p3'));
  });

  it('read back their description', () => {
    expect(iccDescription(buildProfile('display_p3'))).toBe('Display P3 (A1SI)');
    expect(iccDescription(buildProfile('adobe_rgb'))).toBe('Adobe RGB (1998) compatible (A1SI)');
    expect(iccDescription(new Uint8Array(10))).toBeNull();
    expect(iccDescription(Buffer.alloc(200))).toBeNull();
  });

  it('writes a profile file once per content', () => {
    const p = profileBytes('display_p3')!;
    expect(profilePath(p)).toBe(profilePath(p));
    expect(readFileSync(profilePath(p)).equals(Buffer.from(p))).toBe(true);
  });
});

describe('the working space', () => {
  it('is sRGB unless the option names another', () => {
    expect(jobColourSpace({})).toBe('srgb');
    expect(jobColourSpace({ color_profile: null })).toBe('srgb');
    expect(jobColourSpace({ color_profile: 'weird' })).toBe('srgb');
    expect(jobColourSpace({ color_profile: ' Display_P3 ' })).toBe('display_p3');
    expect(jobColourSpace({ color_profile: 'adobe_rgb' })).toBe('adobe_rgb');
  });

  it('knows a source already in it', () => {
    const own = profileBytes('display_p3')!;
    expect(alreadyIn('display_p3', own, 'whatever')).toBe(true);
    expect(alreadyIn('display_p3', new Uint8Array(4), 'Display P3')).toBe(true);
    expect(alreadyIn('adobe_rgb', new Uint8Array(4), 'Display P3')).toBe(false);
    expect(alreadyIn('srgb', new Uint8Array(4), 'sRGB IEC61966-2.1')).toBe(true);
  });

  it('converts the colours users give (sRGB) into it', () => {
    expect(fromSrgb(null, 'display_p3')).toBeNull();
    expect(fromSrgb([10, 20, 30, 128], 'srgb')).toEqual([10, 20, 30, 128]);
    // white and black stay; a saturated sRGB red is less saturated in P3
    expect(fromSrgb([255, 255, 255], 'display_p3')).toEqual([255, 255, 255]);
    expect(fromSrgb([0, 0, 0], 'adobe_rgb')).toEqual([0, 0, 0]);
    const red = fromSrgb([255, 0, 0, 200], 'display_p3')!;
    expect(red[0]).toBeGreaterThan(230);
    expect(red[1]).toBeGreaterThan(50);
    expect(red[3]).toBe(200);
  });

  it('converts an sRGB raster into it through libvips, without clipping', async () => {
    const r = makeRaster(2, 1, 3, 'srgb', Uint8Array.from([255, 0, 0, 128, 128, 128]));
    const p3 = await srgbToSpace(r, 'display_p3');
    expect(p3.colourSpace).toBe('display-p3');
    const d = p3.data as Uint8Array;
    // the sRGB red is inside P3; the two values agree with the colour helper within one level
    const expected = fromSrgb([255, 0, 0], 'display_p3')!;
    for (let k = 0; k < 3; k++) expect(Math.abs(d[k]! - expected[k]!)).toBeLessThanOrEqual(2);
    expect(await srgbToSpace(r, 'srgb')).toBe(r);
  });
});
