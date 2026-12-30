// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect } from 'vitest';
import { extractCursor } from '../pagination';
import { relativizeApiLinks } from '../localLinks';

const NEXT = 'http://127.0.0.1:8013/api/v1/images/?cursor=cD0y&search=a';

describe('extractCursor', () => {
  it('reads next as the app receives it: a path, once apiClient has rewritten the link', () => {
    const { next } = relativizeApiLinks({ next: NEXT });
    expect(next).toBe('/api/v1/images/?cursor=cD0y&search=a');
    expect(extractCursor(next)).toBe('cD0y');
  });

  it('reads a whole URL too', () => {
    expect(extractCursor(NEXT)).toBe('cD0y');
  });

  it('has none without a next page or a cursor', () => {
    expect(extractCursor(null)).toBeNull();
    expect(extractCursor('/api/v1/images/')).toBeNull();
  });
});
