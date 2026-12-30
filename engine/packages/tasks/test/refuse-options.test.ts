// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it } from 'vitest';
import { refuseOptions } from '../src/index.js';

describe('the options a task trusts', () => {
  it('refuses a number that is not finite, and nothing else', () => {
    expect(refuseOptions({ output_format: 'tiff', quality: 90, brightness: null })).toBeNull();
    for (const value of [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN])
      expect(refuseOptions({ brightness: value })).toMatch(/brightness/);
  });
});
