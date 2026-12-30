// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The list filters of `?query=`, shared so that "a JPEG scored over 0.5 and tagged X" means the same pictures on the
// image list and on the batch list. A value that cannot be read filters nothing.
import { sql, type ExpressionBuilder, type RawBuilder, type SqlBool } from 'kysely';
import type { Database } from '@imageprep/db';
import { toDbDate } from '@imageprep/db';

export type Query = Record<string, string | undefined>;

/** A condition on `images_image` alone: its columns are named without the table. */
export type ImageFilter = (eb: ExpressionBuilder<Database, 'images_image'>) => RawBuilder<SqlBool>;

/** `%text%` for `like ... escape '\'`, the text taken literally. */
export const likePattern = (text: string): string =>
  `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** `created_after` and `created_before` as comparisons with a stored date; unreadable ones are left out. */
export function createdBounds(q: Query): ['>=' | '<=', string][] {
  const bounds: ['>=' | '<=', string][] = [];
  for (const [param, op] of [
    ['created_after', '>='],
    ['created_before', '<='],
  ] as const) {
    const value = q[param];
    const when = value ? new Date(value) : null;
    if (when && !Number.isNaN(when.getTime())) bounds.push([op, toDbDate(when)]);
  }
  return bounds;
}

/** `content_type`, `has_ai_score`, `ai_score_min`, `ai_score_max` and `tags`: what is true of one picture. */
export function pictureFilters(q: Query): ImageFilter[] {
  const filters: ImageFilter[] = [];
  if (q.content_type)
    filters.push((eb) => sql<boolean>`${eb.ref('content_type')} = ${q.content_type}`);
  if (q.has_ai_score === 'true')
    filters.push((eb) => sql<boolean>`${eb.ref('ai_detection_score')} is not null`);
  else if (q.has_ai_score === 'false')
    filters.push((eb) => sql<boolean>`${eb.ref('ai_detection_score')} is null`);
  const min = q.ai_score_min !== undefined && q.ai_score_min !== '' ? Number(q.ai_score_min) : NaN;
  if (!Number.isNaN(min))
    filters.push((eb) => sql<boolean>`${eb.ref('ai_detection_score')} >= ${min}`);
  const max = q.ai_score_max !== undefined && q.ai_score_max !== '' ? Number(q.ai_score_max) : NaN;
  if (!Number.isNaN(max))
    filters.push((eb) => sql<boolean>`${eb.ref('ai_detection_score')} <= ${max}`);
  if (q.tags) {
    const ids = q.tags.split(',').map((t) => (/^\s*[+-]?\d+\s*$/.test(t) ? Number(t) : NaN));
    if (!ids.some(Number.isNaN)) {
      filters.push(
        (eb) =>
          sql<boolean>`${eb.ref('id')} in (select image_id from images_image_tags where tag_id in (${sql.join(ids)}))`,
      );
    }
  }
  return filters;
}
