// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What a module adds to the library: kinds of original, fields and filters of the picture list, and rows of its
// own that are deleted and purged as pictures are.
import type { Expression, ExpressionBuilder, SqlBool } from 'kysely';
import type { Database, Db } from '@imageprep/db';
import type { FileKind } from './kinds.js';
import type { ImageRow } from './serialize.js';

/** A table whose rows are deleted and purged as pictures are, with the same columns for it (`id`, `file`, `organization_id`,
 *  `is_deleted`, `deleted_at`). */
export interface DeletableRows {
  readonly table: string;
  /** What the purge's result calls these rows. */
  readonly name: string;
  /** More library files that go with these rows. */
  filesOf(db: Db, organizationId: number, ids: readonly string[]): Promise<DependentFile[]>;
  /** Called in the transaction that deletes the rows, before it does; returns more counts for the result. */
  release(db: Db, organizationId: number, ids: readonly string[]): Promise<Record<string, number>>;
}

export interface DependentFile {
  /** The deleted row's id. */
  owner: string;
  file: string;
}

/** A condition of the picture list for the value of a query parameter. */
export type ImageFilter = (
  value: string,
  eb: ExpressionBuilder<Database, 'images_image'>,
) => Expression<SqlBool>;

export interface LibraryPart {
  kinds?: readonly FileKind[];
  /** More fields of a picture's answer, by names that are not the engine's (`IMAGE_FIELDS`). */
  imageFields?: Readonly<Record<string, (image: ImageRow) => unknown>>;
  /** More filters of the picture list, by query parameter. */
  imageFilters?: Readonly<Record<string, ImageFilter>>;
  deletable?: readonly DeletableRows[];
}
