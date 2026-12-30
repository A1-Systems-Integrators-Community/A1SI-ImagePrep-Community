// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The probe's EXIF seam: the cap is checked after the bomb guard and before the PNG's CRC walk, the read
// comes last, and without a port `exif_data` is `{}`. The real reader is `exif`'s (wired and tested in the sidecar).
import { describe, expect, it } from 'vitest';
import { headerProbeWith, ProbeRefusal, type UploadExifPort } from '../src/probe.js';
import { ImageSafetyError } from '../src/safety.js';
import { DEFAULT_LIMITS } from '../src/safety.js';
import { png } from './helpers.js';

const port = (over: Partial<UploadExifPort> = {}): UploadExifPort & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    oversized: (data) => {
      calls.push('oversized');
      return over.oversized ? over.oversized(data) : null;
    },
    read: (data) => {
      calls.push('read');
      return over.read ? over.read(data) : { Make: 'Cam' };
    },
  };
};

describe('headerProbeWith', () => {
  it('reads the EXIF last, after the checks', async () => {
    const exif = port();
    const result = await headerProbeWith(exif).parse(png(), DEFAULT_LIMITS);
    expect(result.exif).toEqual({ Make: 'Cam' });
    expect(exif.calls).toEqual(['oversized', 'read']);
  });

  it('refuses an oversized block as exif_too_large, before the PNG is verified', async () => {
    const corrupt = Buffer.from(png());
    corrupt[corrupt.length - 8]! ^= 0xff; // an IEND CRC that is wrong: refused only if the cap does not come first
    const exif = port({ oversized: () => 'too big' });
    await expect(headerProbeWith(exif).parse(corrupt, DEFAULT_LIMITS)).rejects.toMatchObject({
      code: 'exif_too_large',
      detail: 'too big',
    });
    expect(exif.calls).toEqual(['oversized']);
    await expect(headerProbeWith(exif).parse(corrupt, DEFAULT_LIMITS)).rejects.toBeInstanceOf(
      ImageSafetyError,
    );
  });

  it('keeps the bomb guard first and the CRC check next, and stores {} without a port', async () => {
    const corrupt = Buffer.from(png());
    corrupt[corrupt.length - 8]! ^= 0xff;
    await expect(headerProbeWith(port()).parse(corrupt, DEFAULT_LIMITS)).rejects.toBeInstanceOf(
      ProbeRefusal,
    );
    expect((await headerProbeWith().parse(png(), DEFAULT_LIMITS)).exif).toEqual({});
    const bomb = png([1, 2, 3], 400, 300);
    const exif = port();
    await expect(
      headerProbeWith(exif).parse(bomb, { ...DEFAULT_LIMITS, maxPixels: 1000 }),
    ).rejects.toMatchObject({ code: 'decompression_bomb' });
    expect(exif.calls).toEqual([]);
  });
});
