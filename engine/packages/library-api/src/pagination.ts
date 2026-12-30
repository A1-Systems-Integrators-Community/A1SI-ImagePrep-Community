// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Cursor pagination of the lists: ordering `-created_at, -id`, 50 a page,
// `{next, previous, results}`, and a cursor made of an offset, a direction and the position (the `created_at` text) of
// the page's edge. The offset is kept while several rows share one position.
import type { FastifyRequest } from 'fastify';
import { HttpError } from '@imageprep/contract';
import { requestOrigin } from './format.js';

export const PAGE_SIZE = 50;

export interface Cursor {
  offset: number;
  reverse: boolean;
  position: string | null;
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** A lenient base64 decode: other characters are skipped, a complete padding ends the data, and data that stops inside
 *  a group is an error. Null for an error or for text or bytes that are not ASCII. */
function looseBase64(value: string): string | null {
  const out: number[] = [];
  let quad = 0;
  let carry = 0;
  let pads = 0;
  for (const c of value) {
    if (c.charCodeAt(0) > 127) return null;
    if (c === '=') {
      if (quad >= 2 && quad + ++pads >= 4) {
        quad = 0;
        break;
      }
      continue;
    }
    const v = BASE64.indexOf(c);
    if (v < 0) continue;
    pads = 0;
    if (quad === 1) out.push((carry << 2) | (v >> 4));
    else if (quad === 2) out.push(((carry & 0x0f) << 4) | (v >> 2));
    else if (quad === 3) out.push(((carry & 0x03) << 6) | v);
    carry = v;
    quad = (quad + 1) % 4;
  }
  if (quad !== 0 || out.some((b) => b > 127)) return null;
  return String.fromCharCode(...out);
}

/** An integer in ASCII text (a sign, spaces around, `_` between digits), or NaN. */
const parseIntText = (text: string): number =>
  /^\s*[+-]?\d+(?:_\d+)*\s*$/.test(text) ? Number(text.replaceAll('_', '')) : NaN;

/** An empty text is the first page; anything it cannot read is a 404. */
export function decodeCursor(value: string | undefined): Cursor {
  const invalid = () => new HttpError(404, null, 'Invalid cursor');
  if (value === undefined) return { offset: 0, reverse: false, position: null };
  const text = looseBase64(value);
  if (text === null) throw invalid();
  const query = new URLSearchParams(text);
  const offset = parseIntText(query.get('o') ?? '0');
  const reverse = parseIntText(query.get('r') ?? '0');
  if (!(offset >= 0) || Number.isNaN(reverse)) throw invalid();
  return { offset: Math.min(offset, 1000), reverse: reverse !== 0, position: query.get('p') };
}

export function encodeCursor(cursor: Cursor): string {
  const query = new URLSearchParams();
  if (cursor.offset !== 0) query.set('o', String(cursor.offset));
  if (cursor.reverse) query.set('r', '1');
  if (cursor.position !== null) query.set('p', cursor.position);
  return Buffer.from(query.toString(), 'latin1').toString('base64');
}

export interface PageRow {
  created_at: string;
}

/** Fetches `limit` rows ordered by the cursor's direction after `position`; `reverse` rows come oldest first. */
export type PageQuery<T> = (args: {
  reverse: boolean;
  position: string | null;
  offset: number;
  limit: number;
}) => Promise<T[]>;

export interface Page<T> {
  next: string | null;
  previous: string | null;
  results: T[];
}

export async function paginate<T extends PageRow>(
  request: FastifyRequest,
  query: PageQuery<T>,
): Promise<{
  rows: T[];
  link: (cursor: string | null) => string | null;
  next: string | null;
  previous: string | null;
}> {
  const raw = (request.query as Record<string, string | undefined>).cursor;
  const cursor = decodeCursor(raw);
  const results = await query({
    reverse: cursor.reverse,
    position: cursor.position,
    offset: cursor.offset,
    limit: PAGE_SIZE + 1,
  });
  let page = results.slice(0, PAGE_SIZE);
  const following = results.length > page.length ? results[results.length - 1]! : null;
  let hasNext: boolean;
  let hasPrevious: boolean;
  let nextPosition: string | null = null;
  let previousPosition: string | null = null;
  if (cursor.reverse) {
    page = page.reverse();
    hasNext = cursor.position !== null || cursor.offset > 0;
    hasPrevious = following !== null;
    if (hasNext) nextPosition = cursor.position;
    if (hasPrevious) previousPosition = following!.created_at;
  } else {
    hasNext = following !== null;
    hasPrevious = cursor.position !== null || cursor.offset > 0;
    if (hasNext) nextPosition = following!.created_at;
    if (hasPrevious) previousPosition = cursor.position;
  }

  const url = (encoded: string): string => {
    const [path, queryText = ''] = (request.raw.url ?? '/').split('?');
    const params = new URLSearchParams(queryText);
    params.set('cursor', encoded);
    const sorted = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `${requestOrigin(request)}${path}?${new URLSearchParams(sorted).toString()}`;
  };

  const nextLink = (): string | null => {
    if (!hasNext) return null;
    let compare =
      page.length > 0 && cursor.reverse && cursor.offset !== 0
        ? page[page.length - 1]!.created_at
        : nextPosition;
    let offset = 0;
    let unique = false;
    let position: string | null = nextPosition;
    for (const item of [...page].reverse()) {
      if (item.created_at !== compare) {
        unique = true;
        position = item.created_at;
        break;
      }
      compare = item.created_at;
      offset += 1;
    }
    if (page.length > 0 && !unique) {
      if (!hasPrevious) {
        offset = PAGE_SIZE;
        position = null;
      } else if (cursor.reverse) {
        offset = 0;
        position = previousPosition;
      } else {
        offset = cursor.offset + PAGE_SIZE;
        position = previousPosition;
      }
    }
    if (page.length === 0) position = nextPosition;
    return url(encodeCursor({ offset, reverse: false, position }));
  };

  const previousLink = (): string | null => {
    if (!hasPrevious) return null;
    let compare =
      page.length > 0 && !cursor.reverse && cursor.offset !== 0
        ? page[0]!.created_at
        : previousPosition;
    let offset = 0;
    let unique = false;
    let position: string | null = previousPosition;
    for (const item of page) {
      if (item.created_at !== compare) {
        unique = true;
        position = item.created_at;
        break;
      }
      compare = item.created_at;
      offset += 1;
    }
    if (page.length > 0 && !unique) {
      if (!hasNext) {
        offset = PAGE_SIZE;
        position = null;
      } else if (cursor.reverse) {
        offset = cursor.offset + PAGE_SIZE;
        position = nextPosition;
      } else {
        offset = 0;
        position = nextPosition;
      }
    }
    if (page.length === 0) position = previousPosition;
    return url(encodeCursor({ offset, reverse: true, position }));
  };

  return { rows: page, link: () => null, next: nextLink(), previous: previousLink() };
}
