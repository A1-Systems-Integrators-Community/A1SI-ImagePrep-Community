// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect } from 'vitest';
import { RESIZE_MODE_NAMES, formatTargetSize } from '../optionLabels';

describe('formatTargetSize', () => {
  it.each([
    [400, 400, '400x400'],
    [1500, 500, '1500x500'],
    // A responsive breakpoint: a width alone, as a srcset descriptor writes it
    [1280, null, '1280w'],
    [null, 720, '720h'],
    [null, null, null],
  ])('%s by %s is %s', (width, height, label) => {
    expect(formatTargetSize(width, height)).toBe(label);
  });
});

describe('RESIZE_MODE_NAMES', () => {
  it('names every mode the API takes, fit_down as "Fit, never enlarge"', () => {
    expect(RESIZE_MODE_NAMES).toEqual({
      fit: 'Fit',
      fit_down: 'Fit, never enlarge',
      fill: 'Fill',
      exact: 'Exact',
      percent: 'Percent',
    });
  });
});
