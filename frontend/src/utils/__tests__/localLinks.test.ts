// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, expect, it } from 'vitest';
import { relativizeApiLinks } from '../localLinks';

describe('relativizeApiLinks', () => {
  it('keeps a loopback API link on the page origin, signature included', () => {
    expect(relativizeApiLinks('http://127.0.0.1:51234/api/v1/images/1/file/?sig=a%3Ab')).toBe(
      '/api/v1/images/1/file/?sig=a%3Ab',
    );
    expect(relativizeApiLinks('http://localhost:8003/api/v1/x/')).toBe('/api/v1/x/');
  });

  it('reaches into objects and arrays, and leaves everything else as it is', () => {
    const blob = new Blob(['x']);
    const result = relativizeApiLinks({
      file_url: 'http://127.0.0.1:1/api/v1/a/',
      thumbnails: { '96': 'http://127.0.0.1:1/api/v1/b/', '200': null },
      list: ['http://127.0.0.1:1/api/v1/c/', 3],
      other: 'https://example.com/api/v1/d/',
      page: 'http://127.0.0.1:1/health/',
      blob,
    });
    expect(result).toEqual({
      file_url: '/api/v1/a/',
      thumbnails: { '96': '/api/v1/b/', '200': null },
      list: ['/api/v1/c/', 3],
      other: 'https://example.com/api/v1/d/',
      page: 'http://127.0.0.1:1/health/',
      blob,
    });
    expect(result.blob).toBe(blob);
  });
});
