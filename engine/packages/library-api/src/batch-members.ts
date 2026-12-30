// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A batch's pictures. A soft-deleted one is out of its batches at once, although its membership row stays until the
// purge (30 days): every read of a batch goes through here (or filters `is_deleted` itself: batch scoring, the bundle export), so a deleted picture is never listed, counted or processed.
import type { Db } from '@imageprep/db';

export const liveBatchImages = (db: Db, batchId: string) =>
  db
    .selectFrom('batches_batchimage as bi')
    .innerJoin('images_image as i', 'i.id', 'bi.image_id')
    .where('bi.batch_id', '=', batchId)
    .where('i.is_deleted', '=', 0);

/** The batch's `image_count`, counted at the read: a delete does not touch the batches. */
export async function liveImageCount(db: Db, batchId: string): Promise<number> {
  const { n } = await liveBatchImages(db, batchId)
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .executeTakeFirstOrThrow();
  return Number(n);
}
