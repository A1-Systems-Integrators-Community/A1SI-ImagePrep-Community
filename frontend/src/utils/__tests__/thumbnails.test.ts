// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect } from 'vitest';
import { PENDING_THUMBNAIL_MAX_AGE_MS, thumbnailPending, thumbnailSrcSet } from '../thumbnails';

describe('thumbnailSrcSet', () => {
  it('lists every stored size with its width, smallest first', () => {
    expect(
      thumbnailSrcSet({
        thumbnails: { '96': 'https://a/96', '200': 'https://a/200', '400': 'https://a/400' },
      }),
    ).toBe('https://a/96 96w, https://a/200 200w, https://a/400 400w');
  });

  it('leaves out sizes not made yet', () => {
    expect(
      thumbnailSrcSet({ thumbnails: { '96': 'https://a/96', '200': null, '400': null } }),
    ).toBe('https://a/96 96w');
  });

  it('is undefined with no thumbnail', () => {
    expect(
      thumbnailSrcSet({ thumbnails: { '96': null, '200': null, '400': null } }),
    ).toBeUndefined();
  });
});

describe('thumbnailPending', () => {
  const now = Date.parse('2026-11-02T12:00:00Z');
  const at = (msAgo: number) => new Date(now - msAgo).toISOString();

  it('is true for a recent image without a thumbnail (it is being made)', () => {
    expect(thumbnailPending({ thumbnail_url: null, created_at: at(30_000) }, now)).toBe(true);
    // The server's clock a little ahead of this one.
    expect(thumbnailPending({ thumbnail_url: null, created_at: at(-5_000) }, now)).toBe(true);
  });

  it('is false once a thumbnail exists, or after the wait has run out', () => {
    expect(thumbnailPending({ thumbnail_url: 'https://a/400', created_at: at(1_000) }, now)).toBe(
      false,
    );
    expect(
      thumbnailPending({ thumbnail_url: null, created_at: at(PENDING_THUMBNAIL_MAX_AGE_MS) }, now),
    ).toBe(false);
  });
});
