// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Bringing a soft-deleted row back within its 30 days: a picture, or a module's (`DeletableRows`). One conditional update, organization and age in the
// same statement: the purge takes only rows at or past the cutoff and deletes their files before their rows, so a row
// still inside it can never be one the purge is working on. A row whose file is gone (an old database backup put back
// after the purge) has nothing to bring back: it is not listed and not restored. Neither is one whose file cannot be
// asked about, so that one bad row never fails the list or the rows restored with it.
import type { Kysely } from 'kysely';
import { fromDbDate, toDbDate, type Database } from '@imageprep/db';
import type { LibraryFiles } from '@imageprep/storage';
import { apiDate } from './format.js';
import { cutoff, RETENTION_MS } from './retention.js';

type Stored = Pick<LibraryFiles, 'exists'>;

/** How many files are asked about at a time. */
const STAT_CHUNK = 32;

type Log = (line: string) => void;

/** Whether there is a file to bring back. The log gets the error's class only: a key holds the file's name. */
async function hasFile(files: Stored, log: Log, key: string): Promise<boolean> {
  try {
    return await files.exists(key);
  } catch (error) {
    log(`A deleted file could not be checked: ${error instanceof Error ? error.name : 'error'}`);
    return false;
  }
}

/** What is soft-deleted in the organization and still inside its 30 days, split by whether its file is there. */
async function deletedRows(
  db: Kysely<Database>,
  files: Stored,
  log: Log,
  now: Date,
  table: string,
  organizationId: number,
  ids?: readonly string[],
): Promise<{ present: string[]; lost: string[] }> {
  let query = db
    // every such table has these columns; the query is typed by the pictures'
    .selectFrom(table as 'images_image')
    .select(['id', 'file'])
    .where('organization_id', '=', organizationId)
    .where('is_deleted', '=', 1)
    .where('deleted_at', '>', cutoff(now));
  if (ids) query = query.where('id', 'in', [...ids]);
  const rows = await query.execute();
  const found: { present: string[]; lost: string[] } = { present: [], lost: [] };
  for (let at = 0; at < rows.length; at += STAT_CHUNK) {
    await Promise.all(
      rows.slice(at, at + STAT_CHUNK).map(async (row) => {
        (found[(await hasFile(files, log, row.file)) ? 'present' : 'lost'] as string[]).push(
          row.id,
        );
      }),
    );
  }
  return found;
}

/** The ids the deleted list leaves out: nothing that can be brought back is behind them. */
export async function lostDeleted(
  db: Kysely<Database>,
  files: Stored,
  log: Log,
  now: Date,
  table: string,
  organizationId: number,
): Promise<string[]> {
  return (await deletedRows(db, files, log, now, table, organizationId)).lost;
}

/** The ids brought back; an id that is another organization's, live, unknown, past its 30 days or without its file is
 *  not among them. */
export async function undelete(
  db: Kysely<Database>,
  files: Stored,
  log: Log,
  now: Date,
  table: string,
  organizationId: number,
  ids: readonly string[],
): Promise<string[]> {
  if (ids.length === 0) return [];
  const { present } = await deletedRows(db, files, log, now, table, organizationId, ids);
  if (present.length === 0) return [];
  const rows = await db
    .updateTable(table as 'images_image')
    .set({ is_deleted: 0, deleted_at: null })
    .where('id', 'in', present)
    .where('organization_id', '=', organizationId)
    .where('is_deleted', '=', 1)
    .where('deleted_at', '>', cutoff(now))
    .returning('id')
    .execute();
  return rows.map((row) => row.id);
}

/** When the purge may take something deleted at `deletedAt` (the column's text), as the API writes a date. */
export function purgeAt(deletedAt: string): string | null {
  return apiDate(toDbDate(new Date(fromDbDate(deletedAt).getTime() + RETENTION_MS)));
}
