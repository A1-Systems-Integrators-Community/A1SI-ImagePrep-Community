// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it } from 'vitest';
import { withoutTokens } from '../../src/policy/headers';

describe('the headers a page’s request leaves with', () => {
  it('lose any launch or main token, however it is written, and nothing else', () => {
    expect(
      withoutTokens({
        'X-ImagePrep-Launch-Token': 'forged',
        'x-imageprep-launch-token': 'forged',
        'X-ImagePrep-Main-Token': 'forged',
        'x-imageprep-main-anything': 'forged',
        Accept: 'image/*',
        'X-Organization-Id': '1',
      }),
    ).toEqual({ Accept: 'image/*', 'X-Organization-Id': '1' });
  });
});
