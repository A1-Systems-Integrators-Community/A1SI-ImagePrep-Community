// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// SQLite caps the host parameters of one statement (32,766 on current builds, 999 on older ones: do not assume), and a
// list that comes from a request or grows with the data (image ids, a job's outputs, a batch's memberships) can be
// longer. Every `IN (...)` list and multi-row insert over such a list goes through these.

/** Items per `IN (...)` statement: well under 999 bound variables with the statement's own few parameters counted. */
export const SQL_CHUNK = 400;

/** Parameters one multi-row insert may bind (older SQLite builds stop at 999). */
export const MAX_PARAMS = 900;

/** Rows per insert of a table with `columns` columns. */
export const rowsPerInsert = (columns: number): number =>
  Math.max(1, Math.floor(MAX_PARAMS / columns));

export function chunked<T>(items: readonly T[], size: number = SQL_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Runs a select once per chunk of `items` and joins the rows (in chunk order: sort afterwards if order matters). */
export async function inChunks<I, T>(
  items: readonly I[],
  run: (chunk: I[]) => Promise<T[]>,
  size: number = SQL_CHUNK,
): Promise<T[]> {
  const out: T[] = [];
  for (const chunk of chunked(items, size)) out.push(...(await run(chunk)));
  return out;
}

/** Runs a write once per chunk of `items`; the sum of what each returns (rows deleted or updated). */
export async function eachChunk<I>(
  items: readonly I[],
  run: (chunk: I[]) => Promise<number | void>,
  size: number = SQL_CHUNK,
): Promise<number> {
  let total = 0;
  for (const chunk of chunked(items, size)) total += (await run(chunk)) ?? 0;
  return total;
}
