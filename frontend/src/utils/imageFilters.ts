// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import type { ImageListParams } from '@/api/endpoints';
import type { FilterValues } from '@/components/ImageGrid/FilterBar';

/** True when any FilterBar control differs from its empty value. */
export function hasActiveFilters(filters: FilterValues): boolean {
  return (
    filters.search !== '' ||
    filters.tags.length > 0 ||
    filters.contentType !== '' ||
    filters.aiScoreRange[0] !== 0 ||
    filters.aiScoreRange[1] !== 1 ||
    filters.dateFrom !== '' ||
    filters.dateTo !== ''
  );
}

/**
 * The start (or the last millisecond) of a `YYYY-MM-DD` day in the browser's time zone, as an ISO
 * instant, so "From" and "To" cover whole local days. Undefined for anything else.
 */
export function localDayBoundary(day: string, edge: 'start' | 'end'): string | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return undefined;
  const [year, month, date] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])];
  const instant =
    edge === 'start'
      ? new Date(year, month, date, 0, 0, 0, 0)
      : new Date(year, month, date, 23, 59, 59, 999);
  return instant.toISOString();
}

/**
 * The `GET /images/` query for the FilterBar values (the list route in
 * `engine/packages/library-api/src/routes/images.ts`). Controls left empty send nothing. The AI-score bounds are sent only
 * when the range is narrower than 0 to 1, because any bound leaves out images without a score.
 */
export function filtersToListParams(filters: FilterValues): ImageListParams {
  const params: ImageListParams = {};
  if (filters.search) params.search = filters.search;
  if (filters.tags.length > 0) params.tags = filters.tags.map((tag) => tag.id).join(',');
  if (filters.contentType) params.content_type = filters.contentType;
  const [scoreMin, scoreMax] = filters.aiScoreRange;
  if (scoreMin > 0) params.ai_score_min = scoreMin;
  if (scoreMax < 1) params.ai_score_max = scoreMax;
  const after = localDayBoundary(filters.dateFrom, 'start');
  if (after) params.created_after = after;
  const before = localDayBoundary(filters.dateTo, 'end');
  if (before) params.created_before = before;
  return params;
}
