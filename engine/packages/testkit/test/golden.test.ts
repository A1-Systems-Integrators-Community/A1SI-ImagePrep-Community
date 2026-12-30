// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';
import {
  compareGolden,
  encodePng,
  formatGolden,
  limitsFor,
  type GoldenSpec,
} from '../src/index.js';
import { gradient, jpegWithMetadata, png, raster, tiff } from './helpers.js';

const spec = (over: Partial<GoldenSpec> = {}): GoldenSpec => ({ id: 'g', class: 'X', ...over });
const nudged = (by: number, count: number) => {
  const r = gradient(24, 24);
  const data = new Uint8Array(r.data);
  for (let i = 0; i < count; i++) data[i * 5 * 4 + 1] = Math.min(255, data[i * 5 * 4 + 1]! + by);
  return { ...r, data };
};

describe('pixel classes', () => {
  const base = gradient(24, 24);
  const expected = { bytes: png(base) };

  it('class X accepts identical samples and refuses one sample off by one, naming the numbers', () => {
    expect(compareGolden(spec(), expected, png(base)).ok).toBe(true);
    const off = compareGolden(spec(), expected, png(nudged(1, 1)));
    expect(off.ok).toBe(false);
    expect(off.checks.find((c) => c.name === 'pixels')?.detail).toMatch(
      /class X: mean 0\.0006.*peak 1 \(max 0\).*1 pixels differ/,
    );
    expect(off.diffImage).toBeInstanceOf(Uint8Array);
  });

  it('class P takes a small difference and refuses a visible one', () => {
    expect(compareGolden(spec({ class: 'P' }), expected, png(nudged(2, 3))).ok).toBe(true);
    const r = compareGolden(spec({ class: 'P' }), expected, png(nudged(60, 40)));
    expect(r.ok).toBe(false);
    expect(r.metrics?.maxAbs).toBe(60);
  });

  it('class V is looser than P and class S shares its pixel limits', () => {
    const wobble = nudged(5, 30);
    expect(compareGolden(spec({ class: 'P' }), expected, png(wobble)).ok).toBe(false);
    expect(compareGolden(spec({ class: 'V' }), expected, png(wobble)).ok).toBe(true);
    expect(compareGolden(spec({ class: 'S' }), expected, png(wobble)).ok).toBe(true);
  });

  it('class R compares size and format, not pixels', () => {
    const other = raster(24, 24, () => [1, 2, 3, 255]);
    const ok = compareGolden(spec({ class: 'R' }), expected, png(other));
    expect(ok.ok).toBe(true);
    expect(ok.checks.map((c) => c.name)).toEqual(['format', 'size']);
    expect(compareGolden(spec({ class: 'R' }), expected, png(gradient(10, 10))).ok).toBe(false);
  });

  it('refuses a different size, a different format and an undecodable output with a reason', () => {
    const size = compareGolden(spec(), expected, png(gradient(10, 10)));
    expect(size.ok).toBe(false);
    expect(size.checks.find((c) => c.name === 'size')?.detail).toBe('24x24 against 10x10');
    const fmt = compareGolden(spec({ class: 'V' }), expected, jpegWithMetadata(base, null, null));
    expect(fmt.checks.find((c) => c.name === 'format')?.ok).toBe(false);
    const bad = compareGolden(spec(), expected, Buffer.from('not an image'));
    expect(bad.checks.find((c) => c.name === 'decode')?.detail).toMatch(/no decoder for unknown/);
  });

  it('uses a lossless reference for what the kit cannot decode', () => {
    const webpLike = Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBP'), Buffer.from('xxxx')]);
    const r = compareGolden(spec({ class: 'P' }), { bytes: webpLike, ref: png(base) }, png(base));
    expect(r.checks.find((c) => c.name === 'pixels')?.ok).toBe(true);
    expect(r.checks.find((c) => c.name === 'format')?.ok).toBe(false);
  });

  it('exactBytes also requires identical bytes: the same pixels in other bytes fail', () => {
    const a = png(base);
    const b = new Uint8Array(PNG.sync.write(PNG.sync.read(Buffer.from(a)), { deflateLevel: 0 })); // same samples, other bytes
    const r = compareGolden(spec({ exactBytes: true }), { bytes: a }, b);
    expect(r.checks.find((c) => c.name === 'pixels')?.ok).toBe(true);
    expect(r.checks.find((c) => c.name === 'bytes')?.ok).toBe(false);
    expect(compareGolden(spec({ exactBytes: true }), { bytes: a }, a).ok).toBe(true);
  });

  it('compares non-images as bytes', () => {
    expect(compareGolden(spec(), { bytes: Buffer.from('abc') }, Buffer.from('abc')).ok).toBe(true);
    expect(compareGolden(spec(), { bytes: Buffer.from('abc') }, Buffer.from('abd')).ok).toBe(false);
  });
});

describe('metadata check', () => {
  const img = gradient(8, 8);
  const icc = Buffer.from('profile-A'.repeat(10));

  it('passes equal EXIF and ICC and fails a changed tag or profile, naming it', () => {
    const want = { bytes: jpegWithMetadata(img, tiff('Canon', 6), icc) };
    const same = compareGolden(
      spec({ class: 'V', metadata: true }),
      want,
      jpegWithMetadata(img, tiff('Canon', 6), icc),
    );
    expect(same.ok).toBe(true);
    const tag = compareGolden(
      spec({ class: 'V', metadata: true }),
      want,
      jpegWithMetadata(img, tiff('Nikon', 6), icc),
    );
    expect(tag.checks.find((c) => c.name === 'metadata')?.detail).toMatch(
      /exif\.IFD0\.0x010f: "Canon" -> "Nikon"/,
    );
    const prof = compareGolden(
      spec({ class: 'V', metadata: true }),
      want,
      jpegWithMetadata(img, tiff('Canon', 6), Buffer.from('profile-B'.repeat(10))),
    );
    expect(prof.checks.find((c) => c.name === 'metadata')?.detail).toMatch(/icc\.sha256/);
    const lost = compareGolden(
      spec({ class: 'V', metadata: true }),
      want,
      jpegWithMetadata(img, null, null),
    );
    expect(lost.ok).toBe(false);
  });

  it('leaves out the listed tags', () => {
    const want = { bytes: jpegWithMetadata(img, tiff('Canon', 6), null) };
    const got = jpegWithMetadata(img, tiff('Nikon', 6), null);
    expect(
      compareGolden(
        spec({ class: 'V', metadata: true, metadataIgnore: ['IFD0.0x010f'] }),
        want,
        got,
      ).ok,
    ).toBe(true);
  });
});

describe('JSON goldens', () => {
  const j = (v: unknown) => Buffer.from(JSON.stringify(v));

  it('compares structurally, with ignores and the class S tolerance on numbers', () => {
    const want = { bytes: j({ score: 0.5, verdict: 'ai', at: 1 }) };
    expect(
      compareGolden(
        spec({ json: true, ignore: ['$.at'] }),
        want,
        j({ score: 0.5, verdict: 'ai', at: 2 }),
      ).ok,
    ).toBe(true);
    expect(
      compareGolden(spec({ json: true }), want, j({ score: 0.5, verdict: 'ai', at: 2 })).ok,
    ).toBe(false);
    const near = j({ score: 0.53, verdict: 'ai', at: 1 });
    expect(compareGolden(spec({ json: true, class: 'S' }), want, near).ok).toBe(true);
    expect(compareGolden(spec({ json: true, class: 'X' }), want, near).ok).toBe(false);
    expect(
      compareGolden(spec({ json: true, class: 'S' }), want, j({ score: 0.9, verdict: 'ai', at: 1 }))
        .ok,
    ).toBe(false);
  });
});

describe('tolerance rules', () => {
  it('a loosened tolerance needs an accepted.json id', () => {
    expect(() => limitsFor(spec({ class: 'P', tolerance: { meanAbs: 1 } }))).toThrow(
      /needs an accepted.json entry/,
    );
    expect(
      limitsFor(spec({ class: 'P', tolerance: { meanAbs: 1 }, accepted: 'A-P04' })),
    ).toMatchObject({ meanAbs: 1, maxAbs: 3 });
    expect(limitsFor(spec({ class: 'R' }))).toBeNull();
  });

  it('formats a result a person can read', () => {
    const r = compareGolden(spec(), { bytes: png(gradient(4, 4)) }, encodePng(gradient(5, 4)));
    expect(formatGolden(r)).toMatch(
      /golden g \(class X\): FAILED\n {2}ok {3}format: png against png\n {2}FAIL size: 4x4 against 5x4/,
    );
  });
});
