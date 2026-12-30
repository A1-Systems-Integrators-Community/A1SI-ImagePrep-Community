// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Retention: a soft-deleted image is purged 30 days after the delete, with its outputs, thumbnails, batch links and
// history, and so are the modules' rows that are deleted the same way (`DeletableRows`). Files first, rows second, so a run cut short is finished by the next
// one. Files are deleted only under the organization's prefix `<org id>/`. Nothing here logs a key or a file name.
import { sql } from 'kysely';
import { toDbDate, tx } from '@imageprep/db';
import type { LibraryContext } from './format.js';
import type { DeletableRows } from './parts.js';

export const RETENTION_MS = 30 * 24 * 3600 * 1000;
export const ROW_CHUNK = 500;
export const RUN_SECONDS = 60;

export interface PurgeResult {
  organization_id: number;
  images: number;
  outputs: number;
  /** The modules' rows, by the names they give them. */
  more: Record<string, number>;
  objects: number;
  held: number;
  done: boolean;
}

export function cutoff(now: Date): string {
  return toDbDate(new Date(now.getTime() - RETENTION_MS));
}

export function orgPrefix(organizationId: number): string {
  if (!Number.isInteger(organizationId) || organizationId <= 0) {
    throw new Error('an organization id is a positive integer');
  }
  return `${organizationId}/`;
}

/** The time budget of one run: the first step always runs; a later one starts only when the longest so far fits. */
class RunBudget {
  private started: number | null = null;
  private longest = 0;
  constructor(
    private readonly deadline: number,
    private readonly clock: () => number,
  ) {}
  startStep(): boolean {
    const now = this.clock();
    if (this.started !== null) {
      this.longest = Math.max(this.longest, now - this.started);
      if (now + this.longest > this.deadline) return false;
    }
    this.started = now;
    return true;
  }
}

const deletable = (ctx: LibraryContext) => ctx.parts.flatMap((part) => part.deletable ?? []);

export async function expiredOrganizations(
  ctx: LibraryContext,
  now = ctx.deps.clock.now(),
): Promise<number[]> {
  const limit = cutoff(now);
  const ids = new Set<number>();
  for (const table of ['images_image', ...deletable(ctx).map((rows) => rows.table)]) {
    const rows = await ctx.deps.db
      // every table of the list has these columns; the query is typed by the first
      .selectFrom(table as 'images_image')
      .select('organization_id')
      .distinct()
      .where('is_deleted', '=', 1)
      .where('deleted_at', '<=', limit)
      .execute();
    rows.forEach((r) => ids.add(r.organization_id));
  }
  return [...ids].sort((a, b) => a - b);
}

async function deleteKeys(
  ctx: LibraryContext,
  organizationId: number,
  keys: Iterable<string>,
): Promise<{ sent: number; failed: Map<string, string> }> {
  const prefix = orgPrefix(organizationId);
  const wanted = new Set([...keys].filter(Boolean));
  const inside = [...wanted].filter((k) => k.startsWith(prefix)).sort();
  const outside = wanted.size - inside.length;
  if (outside) {
    ctx.deps.log(
      `Retention: ${outside} stored keys of organization ${prefix} are outside its prefix; left`,
    );
  }
  const failed = new Map<string, string>();
  for (const key of inside) {
    try {
      await ctx.files.delete(key);
    } catch (error) {
      failed.set(key, error instanceof Error ? error.name : 'Error');
    }
  }
  return { sent: inside.length, failed };
}

const heldRows = (keysByRow: Map<string, Set<string>>, failed: Map<string, string>): Set<string> =>
  new Set(
    [...keysByRow].filter(([, keys]) => [...keys].some((k) => failed.has(k))).map(([row]) => row),
  );

type Counts = Record<string, number>;

const OWN_COUNTS = ['images', 'outputs', 'objects', 'held'] as const;
const isOwnCount = (name: string): name is (typeof OWN_COUNTS)[number] =>
  (OWN_COUNTS as readonly string[]).includes(name);

async function purgeImageChunk(
  ctx: LibraryContext,
  orgId: number,
  limit: string,
  skip: Set<string>,
  budget: RunBudget,
): Promise<Counts | 'stopped' | null> {
  const { db } = ctx.deps;
  let q = db
    .selectFrom('images_image')
    .select(['id', 'file'])
    .where('organization_id', '=', orgId)
    .where('is_deleted', '=', 1)
    .where('deleted_at', '<=', limit);
  if (skip.size) q = q.where('id', 'not in', [...skip]);
  const chunk = await q.orderBy('deleted_at').orderBy('id').limit(ROW_CHUNK).execute();
  if (chunk.length === 0) return null;
  if (!budget.startStep()) return 'stopped';
  const keysByImage = new Map(chunk.map((r) => [r.id, new Set([r.file])]));
  const outputs = await db
    .selectFrom('images_outputimage as o')
    .innerJoin('images_image as i', 'i.id', 'o.source_id')
    .select(['o.id', 'o.source_id', 'o.file'])
    .where('o.source_id', 'in', [...keysByImage.keys()])
    .where('i.organization_id', '=', orgId)
    .execute();
  for (const o of outputs) keysByImage.get(o.source_id)!.add(o.file);
  const { sent, failed } = await deleteKeys(
    ctx,
    orgId,
    [...keysByImage.values()].flatMap((k) => [...k]),
  );
  const held = heldRows(keysByImage, failed);
  if (held.size) {
    ctx.deps.log(
      `Retention: ${held.size} images of organization ${orgPrefix(orgId)} kept: ${failed.size} of their files could not be deleted (${[...new Set(failed.values())].sort().join(', ')}); retried next run`,
    );
  }
  held.forEach((h) => skip.add(h));
  const ids = [...keysByImage.keys()].filter((id) => !held.has(id));
  const outputIds = outputs.filter((o) => !held.has(o.source_id)).map((o) => o.id);
  const deleted = await tx(db, async (trx) => {
    if (outputIds.length) {
      await trx
        .deleteFrom('processing_processinghistory')
        .where('output_id', 'in', outputIds)
        .execute();
      await trx.deleteFrom('images_outputimage').where('id', 'in', outputIds).execute();
    }
    let n = 0;
    if (ids.length) {
      const batches = (
        await trx
          .selectFrom('batches_batchimage as bi')
          .innerJoin('batches_batch as b', 'b.id', 'bi.batch_id')
          .select('bi.batch_id')
          .distinct()
          .where('bi.image_id', 'in', ids)
          .where('b.organization_id', '=', orgId)
          .execute()
      ).map((b) => b.batch_id);
      await trx.deleteFrom('batches_batchimage').where('image_id', 'in', ids).execute();
      await trx.deleteFrom('processing_processinghistory').where('image_id', 'in', ids).execute();
      await trx.deleteFrom('images_outputimage').where('source_id', 'in', ids).execute();
      await trx.deleteFrom('images_image_tags').where('image_id', 'in', ids).execute();
      const res = await trx
        .deleteFrom('images_image')
        .where('id', 'in', ids)
        .where('organization_id', '=', orgId)
        .where('is_deleted', '=', 1)
        .where('deleted_at', '<=', limit)
        .executeTakeFirst();
      n = Number(res.numDeletedRows);
      if (batches.length) {
        await sql`update batches_batch set image_count = coalesce((select count(*) from batches_batchimage where batch_id = batches_batch.id), 0) where id in (${sql.join(batches)}) and organization_id = ${orgId}`.execute(
          trx,
        );
      }
    }
    return n;
  });
  return {
    images: deleted,
    outputs: outputIds.length,
    objects: sent - failed.size,
    held: held.size,
  };
}

/** A chunk of a module's rows: their files, what refers to them, then the rows. */
async function purgeRowsChunk(
  rows: DeletableRows,
  ctx: LibraryContext,
  orgId: number,
  limit: string,
  skip: Set<string>,
  budget: RunBudget,
): Promise<Counts | 'stopped' | null> {
  const { db } = ctx.deps;
  // the table has the columns of `images_image` that are used here; the queries are typed by it
  const table = rows.table as 'images_image';
  let q = db
    .selectFrom(table)
    .select(['id', 'file'])
    .where('organization_id', '=', orgId)
    .where('is_deleted', '=', 1)
    .where('deleted_at', '<=', limit);
  if (skip.size) q = q.where('id', 'not in', [...skip]);
  const chunk = await q.orderBy('deleted_at').orderBy('id').limit(ROW_CHUNK).execute();
  if (chunk.length === 0) return null;
  if (!budget.startStep()) return 'stopped';
  const keysByRow = new Map(chunk.map((r) => [r.id, new Set([r.file])]));
  for (const { owner, file } of await rows.filesOf(db, orgId, [...keysByRow.keys()]))
    keysByRow.get(owner)?.add(file);
  const { sent, failed } = await deleteKeys(
    ctx,
    orgId,
    [...keysByRow.values()].flatMap((k) => [...k]),
  );
  const held = heldRows(keysByRow, failed);
  held.forEach((h) => skip.add(h));
  const ids = [...keysByRow.keys()].filter((id) => !held.has(id));
  let counts: Counts = {};
  if (ids.length) {
    await tx(db, async (trx) => {
      counts = await rows.release(trx, orgId, ids);
      const gone = await trx
        .deleteFrom(table)
        .where('id', 'in', ids)
        .where('organization_id', '=', orgId)
        .where('is_deleted', '=', 1)
        .where('deleted_at', '<=', limit)
        .executeTakeFirst();
      counts = { ...counts, [rows.name]: Number(gone.numDeletedRows) };
    });
  }
  return { ...counts, objects: sent - failed.size, held: held.size };
}

/** Hard-deletes what one organization soft-deleted 30 days or more ago. Every query filters on the organization; `done` is false when the time budget stopped it with rows left (the caller runs it again). */
export async function purgeDeleted(
  ctx: LibraryContext,
  organizationId: number,
  options: { now?: Date; deadlineMs?: number; clock?: () => number } = {},
): Promise<PurgeResult> {
  orgPrefix(organizationId);
  const clock = options.clock ?? (() => performance.now());
  const budget = new RunBudget(clock() + (options.deadlineMs ?? RUN_SECONDS * 1000), clock);
  const limit = cutoff(options.now ?? ctx.deps.clock.now());
  const result: PurgeResult = {
    organization_id: organizationId,
    images: 0,
    outputs: 0,
    more: {},
    objects: 0,
    held: 0,
    done: true,
  };
  const chunkFns = [
    purgeImageChunk,
    ...deletable(ctx).map((rows) => purgeRowsChunk.bind(null, rows)),
  ];
  for (const chunkFn of chunkFns) {
    const skip = new Set<string>();
    for (;;) {
      const counts = await chunkFn(ctx, organizationId, limit, skip, budget);
      if (counts === null) break;
      if (counts === 'stopped') {
        result.done = false;
        return result;
      }
      for (const [name, value] of Object.entries(counts)) {
        if (isOwnCount(name)) result[name] += value;
        else result.more[name] = (result.more[name] ?? 0) + value;
      }
    }
  }
  return result;
}
