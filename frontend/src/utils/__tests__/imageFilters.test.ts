// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { describe, it, expect } from 'vitest';
import type { FilterValues } from '@/components/ImageGrid/FilterBar';
import { filtersToListParams, hasActiveFilters, localDayBoundary } from '../imageFilters';

const EMPTY: FilterValues = {
  search: '',
  contentType: '',
  aiScoreRange: [0, 1],
  tags: [],
  dateFrom: '',
  dateTo: '',
};

describe('hasActiveFilters', () => {
  it('is false for the empty filter set', () => {
    expect(hasActiveFilters(EMPTY)).toBe(false);
  });

  it.each<[string, Partial<FilterValues>]>([
    ['search', { search: 'cat' }],
    ['tags', { tags: [{ id: 1, name: 'a', color: '' }] }],
    ['content type', { contentType: 'image/png' }],
    ['AI-score minimum', { aiScoreRange: [0.2, 1] }],
    ['AI-score maximum', { aiScoreRange: [0, 0.8] }],
    ['from date', { dateFrom: '2026-10-01' }],
    ['to date', { dateTo: '2026-10-31' }],
  ])('is true when %s is set', (_label, change) => {
    expect(hasActiveFilters({ ...EMPTY, ...change })).toBe(true);
  });
});

describe('localDayBoundary', () => {
  it('returns local midnight for the start of a day', () => {
    const iso = localDayBoundary('2026-10-05', 'start');
    expect(iso).toBe(new Date(2026, 9, 5, 0, 0, 0, 0).toISOString());
  });

  it('returns the last local millisecond for the end of a day', () => {
    const iso = localDayBoundary('2026-10-05', 'end');
    expect(iso).toBe(new Date(2026, 9, 5, 23, 59, 59, 999).toISOString());
  });

  it('returns undefined for an empty or malformed value', () => {
    expect(localDayBoundary('', 'start')).toBeUndefined();
    expect(localDayBoundary('05/10/2026', 'end')).toBeUndefined();
  });
});

describe('filtersToListParams', () => {
  it('sends nothing for the empty filter set', () => {
    expect(filtersToListParams(EMPTY)).toEqual({});
  });

  it('maps every control to the backend query parameter', () => {
    const params = filtersToListParams({
      search: 'cat',
      contentType: 'image/jpeg',
      aiScoreRange: [0.25, 0.75],
      tags: [
        { id: 3, name: 'a', color: '' },
        { id: 7, name: 'b', color: '' },
      ],
      dateFrom: '2026-10-01',
      dateTo: '2026-10-31',
    });
    expect(params).toEqual({
      search: 'cat',
      tags: '3,7',
      content_type: 'image/jpeg',
      ai_score_min: 0.25,
      ai_score_max: 0.75,
      created_after: new Date(2026, 9, 1, 0, 0, 0, 0).toISOString(),
      created_before: new Date(2026, 9, 31, 23, 59, 59, 999).toISOString(),
    });
  });

  it('sends tags as one comma-separated value, never an array', () => {
    const params = filtersToListParams({ ...EMPTY, tags: [{ id: 4, name: 'x', color: '' }] });
    expect(params.tags).toBe('4');
  });

  it('sends only the AI-score bound that differs from the full range', () => {
    expect(filtersToListParams({ ...EMPTY, aiScoreRange: [0.4, 1] })).toEqual({
      ai_score_min: 0.4,
    });
    expect(filtersToListParams({ ...EMPTY, aiScoreRange: [0, 0.6] })).toEqual({
      ai_score_max: 0.6,
    });
  });

  it('sends only the date bound that is set', () => {
    expect(filtersToListParams({ ...EMPTY, dateTo: '2026-10-31' })).toEqual({
      created_before: new Date(2026, 9, 31, 23, 59, 59, 999).toISOString(),
    });
  });
});
