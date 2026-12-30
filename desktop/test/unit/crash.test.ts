// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it } from 'vitest';
import { crashMessage, isFinal, offersRestore } from '../../src/crash';

describe('crashMessage', () => {
  it('names what the sidecar refused with, and says only that it stopped otherwise', () => {
    expect(crashMessage(4)).toContain('another copy');
    expect(crashMessage(3)).toContain('keys');
    expect(crashMessage(5)).toContain('not private');
    expect(crashMessage(6)).toContain('damaged');
    expect(crashMessage(7)).toContain('newer version');
    expect(crashMessage(8)).toContain('no backup');
    for (const code of [null, 1, 99]) expect(crashMessage(code)).toContain('stopped');
  });

  it('offers a restore only when the database is why, and no restart for what cannot change', () => {
    const codes = [null, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect(codes.filter(offersRestore)).toEqual([6, 7, 10]);
    expect(codes.filter(isFinal)).toEqual([4, 6, 7, 8, 10]);
  });
});
