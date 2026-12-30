// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect } from 'vitest';
import { LINK_LIFETIME_MS, linksMayHaveExpired } from '../imageLinks';

describe('linksMayHaveExpired', () => {
  const fetchedAt = 1_000_000;

  it('is false before any links arrived', () => {
    expect(linksMayHaveExpired(null, fetchedAt + LINK_LIFETIME_MS * 2)).toBe(false);
  });

  it('is false while the links are younger than their lifetime', () => {
    expect(linksMayHaveExpired(fetchedAt, fetchedAt)).toBe(false);
    expect(linksMayHaveExpired(fetchedAt, fetchedAt + LINK_LIFETIME_MS - 1)).toBe(false);
  });

  it('is true once the lifetime has passed', () => {
    expect(linksMayHaveExpired(fetchedAt, fetchedAt + LINK_LIFETIME_MS)).toBe(true);
  });

  it('stays under the hour the API signs links for', () => {
    expect(LINK_LIFETIME_MS).toBeLessThan(60 * 60 * 1000);
  });

  it('reads the clock when no time is given', () => {
    expect(linksMayHaveExpired(Date.now())).toBe(false);
    expect(linksMayHaveExpired(Date.now() - LINK_LIFETIME_MS)).toBe(true);
  });
});
