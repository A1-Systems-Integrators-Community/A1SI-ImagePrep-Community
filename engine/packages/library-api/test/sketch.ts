// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A module made up for these tests, to hold the library to what it promises one (`src/parts.ts`): "sketches", a kind of
// original, and "boards", rows of its own that pictures point at and that are deleted and purged as pictures are.
import { sql } from 'kysely';
import { withMigrations, type Db } from '@imageprep/db';
import { kindOf, type FileKind, type LibraryPart } from '../src/index.js';

/** The engine's tables and the module's. */
export const SKETCH_MIGRATIONS = withMigrations([
  {
    id: 'sketch_0001_boards',
    sql: `
create table sketch_board (
  id char(32) not null primary key,
  file varchar(500) not null,
  is_deleted bool not null,
  deleted_at datetime null,
  organization_id bigint not null references accounts_organization (id) deferrable initially deferred
);
create table sketch_note (
  id integer not null primary key,
  file varchar(500) not null,
  organization_id bigint not null references accounts_organization (id) deferrable initially deferred,
  board_id char(32) not null references sketch_board (id) deferrable initially deferred
);
alter table images_image add column board_id char(32) null
  references sketch_board (id) on delete set null deferrable initially deferred;`,
  },
]);

/** `.skt` files start with `SKT1`, `.sk2` files with `SKT2`. */
export const sketchKind = (change: Partial<FileKind> = {}): FileKind => ({
  extensions: new Set(['.skt', '.sk2']),
  contentType: 'image/x-sketch',
  maxFileSize: 4000,
  matches: (name, head) =>
    Buffer.from(head).toString('latin1', 0, 4) === (/\.sk2$/i.test(name) ? 'SKT2' : 'SKT1'),
  mismatch: 'sketch_mismatch',
  notScored: 'A sketch has no score.',
  notShown: { code: 'sketch_original', detail: 'A sketch is not shown; download it instead.' },
  ...change,
});

/** A sketch of `size` bytes. */
export const sketch = (size = 400, head = 'SKT1'): Buffer =>
  Buffer.concat([Buffer.from(head), Buffer.alloc(size - 4, 7)]);

/** What the module adds to the library; `change` changes its kind of file. */
export function sketches(change: Partial<FileKind> = {}): LibraryPart {
  const kind = sketchKind(change);
  return {
    kinds: [kind],
    imageFields: { is_sketch: (image) => kindOf([kind], image.file) !== undefined },
    imageFilters: { board: (value) => sql<boolean>`board_id = ${value}` },
    deletable: [
      {
        table: 'sketch_board',
        name: 'boards',
        async filesOf(db, organizationId, ids) {
          const notes = await sql<{ owner: string; file: string }>`
            select board_id as owner, file from sketch_note
            where organization_id = ${organizationId} and board_id in (${sql.join(ids)})`.execute(
            db,
          );
          return notes.rows;
        },
        async release(db, organizationId, ids) {
          const gone = await sql`
            delete from sketch_note
            where organization_id = ${organizationId} and board_id in (${sql.join(ids)})`.execute(
            db,
          );
          return { notes: Number(gone.numAffectedRows) };
        },
      },
    ],
  };
}

/** A board, deleted at `deletedAt` or live, and the notes pinned to it. */
export async function insertBoard(
  db: Db,
  board: { id: string; file: string; deletedAt?: string; org?: number; notes?: string[] },
): Promise<void> {
  const { id, file, deletedAt = null, org = 1, notes = [] } = board;
  await sql`insert into sketch_board (id, file, is_deleted, deleted_at, organization_id)
    values (${id}, ${file}, ${deletedAt === null ? 0 : 1}, ${deletedAt}, ${org})`.execute(db);
  for (const note of notes)
    await sql`insert into sketch_note (file, organization_id, board_id)
      values (${note}, ${org}, ${id})`.execute(db);
}

export const boardIds = async (db: Db): Promise<string[]> =>
  (await sql<{ id: string }>`select id from sketch_board order by id`.execute(db)).rows.map(
    (row) => row.id,
  );
