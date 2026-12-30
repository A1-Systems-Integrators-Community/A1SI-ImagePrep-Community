// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it } from 'vitest';
import { parseAccent } from '../../src/accent';

describe('parseAccent', () => {
  it('turns the OS’s rrggbbaa into #rrggbb, for an opaque colour', () => {
    expect(parseAccent('0078D4FF')).toBe('#0078d4');
    expect(parseAccent('0078d4ff')).toBe('#0078d4');
    expect(parseAccent('#FF8800')).toBe('#ff8800');
    expect(parseAccent('ff8800')).toBe('#ff8800');
  });

  it('refuses a colour that is see-through', () => {
    expect(parseAccent('0078d480')).toBeNull();
    expect(parseAccent('0078d400')).toBeNull();
  });

  it('refuses anything that is not six or eight hex digits', () => {
    for (const bad of [
      '',
      'red',
      '#fff',
      '0078d4f',
      '0078d4fff',
      'zzzzzz',
      '#0078d4; x',
      ' 0078d4',
      '0078d4\n',
    ]) {
      expect(parseAccent(bad), JSON.stringify(bad)).toBeNull();
    }
  });

  it('refuses what is not text', () => {
    for (const bad of [undefined, null, 0x0078d4, { toString: () => '0078d4' }, ['0078d4']]) {
      expect(parseAccent(bad)).toBeNull();
    }
  });
});
