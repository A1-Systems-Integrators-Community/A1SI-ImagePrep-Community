// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// /batches/. Every query filters on the active organization;
// image ids in a body are kept only when they are the organization's own, live images.
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { sql, type Kysely, type Selectable } from 'kysely';
import { z } from 'zod';
import { HttpError, coerceChar } from '@imageprep/contract';
import { tx, type BatchesBatchTable, type Database } from '@imageprep/db';
import { FieldErrors, parse, requireOrg, requireSession } from '@imageprep/http';
import {
  apiDate,
  createdBounds,
  imagesJson,
  likePattern,
  liveBatchImages,
  liveImageCount,
  newId,
  nowDb,
  paginate,
  pictureFilters,
  uuidOut,
  type ImageRow,
} from '@imageprep/library-api';
import { eachChunk, inChunks, rowsPerInsert } from '../chunks.js';
import type { JobsApiContext } from '../context.js';
import { batchRunJson, jobNames } from '../job-json.js';
import { jsonText, parseUuid } from '../batches-values.js';

type BatchRow = Selectable<BatchesBatchTable>;
type Executor = Kysely<Database>;

const NO_BATCH = 'No Batch matches the given query.';
const BATCH_GONE = 'Batch not found.';
/** The first images, as the batch detail's preview. */
const DETAIL_IMAGES = 20;
const RUNS = 50;

/** Seams for tests only: what runs between the route's load of the batch and its write transaction. */
export const batchSeams: { afterLoad: (() => Promise<void>) | null } = { afterLoad: null };

const BatchBody = z.object({
  name: coerceChar({ max: 255 }),
  description: coerceChar({ blank: true }).optional(),
});

/** A batch as the API shows it. */
async function batchJson(db: Executor, row: BatchRow, extra: Record<string, unknown> = {}) {
  const user =
    row.created_by_id === null
      ? undefined
      : await db
          .selectFrom('auth_user')
          .select('username')
          .where('id', '=', row.created_by_id)
          .executeTakeFirst();
  return {
    id: uuidOut(row.id),
    organization: row.organization_id,
    created_by: row.created_by_id,
    created_by_username: user?.username ?? null,
    name: row.name,
    description: row.description,
    image_count: await liveImageCount(db, row.id),
    created_at: apiDate(row.created_at),
    updated_at: apiDate(row.updated_at),
    ...extra,
  };
}

/**
 * The body of adding and removing images: `image_ids`, a list of at least one UUID.
 * Returns the ids in the database form.
 */
function imageIdsOf(body: unknown): string[] {
  const data = parse(z.object({ image_ids: z.unknown() }).loose(), body) as Record<string, unknown>;
  const value = data.image_ids;
  const fail = (message: unknown): never => {
    throw new FieldErrors({ image_ids: message });
  };
  if (value === undefined) fail(['This field is required.']);
  if (value === null) fail(['This field may not be null.']);
  if (!Array.isArray(value)) {
    const type =
      typeof value === 'string'
        ? 'str'
        : typeof value === 'boolean'
          ? 'bool'
          : typeof value === 'number'
            ? Number.isInteger(value)
              ? 'int'
              : 'float'
            : 'dict';
    // A string or an object is "not a list", and so is a number or a bool.
    fail([`Expected a list of items but got type "${type}".`]);
  }
  const list = value as unknown[];
  const errors: Record<string, string[]> = {};
  const ids: string[] = [];
  list.forEach((item, index) => {
    if (item === null) errors[String(index)] = ['This field may not be null.'];
    else {
      const id = parseUuid(item);
      if (id === null) errors[String(index)] = ['Must be a valid UUID.'];
      else ids.push(id);
    }
  });
  if (Object.keys(errors).length) fail(errors);
  if (list.length < 1) fail(['Ensure this field has at least 1 elements.']);
  return ids;
}

/** The order `Image.objects.filter(...)` gave: newest first, the id breaking a tie. */
const newestFirst = (
  a: { created_at: string; id: string },
  b: { created_at: string; id: string },
): number =>
  a.created_at < b.created_at
    ? 1
    : a.created_at > b.created_at
      ? -1
      : a.id < b.id
        ? 1
        : a.id > b.id
          ? -1
          : 0;

export function registerBatches(app: FastifyInstance, ctx: JobsApiContext): void {
  const { db } = ctx.deps;
  const guards = [requireSession(ctx.deps), requireOrg(ctx.deps)];
  const orgOf = (request: FastifyRequest) => request.org!.id;

  /** The organization's batch, or a 404 (any id that is not a UUID is not found). */
  const findBatch = async (request: FastifyRequest, raw: string): Promise<BatchRow> => {
    const id = parseUuid(raw);
    const row =
      id === null
        ? undefined
        : await db
            .selectFrom('batches_batch')
            .selectAll()
            .where('id', '=', id)
            .where('organization_id', '=', orgOf(request))
            .executeTakeFirst();
    if (!row) throw new HttpError(404, null, NO_BATCH);
    return row;
  };

  /** The batch inside this write transaction, or null when it was deleted since the request loaded it. */
  const lockBatch = (trx: Executor, batch: BatchRow, orgId: number) =>
    trx
      .selectFrom('batches_batch')
      .selectAll()
      .where('id', '=', batch.id)
      .where('organization_id', '=', orgId)
      .executeTakeFirst();

  /** `Batch.update_image_count`: `image_count` only (`update_fields`, so `updated_at` stays). */
  const updateImageCount = async (trx: Executor, batchId: string): Promise<number> => {
    const n = await liveImageCount(trx, batchId);
    await trx
      .updateTable('batches_batch')
      .set({ image_count: n })
      .where('id', '=', batchId)
      .execute();
    return n;
  };

  // ---- list and create --------------------------------------------------------------------------------------

  app.get('/api/v1/batches/', { preHandler: guards }, async (request) => {
    const orgId = orgOf(request);
    const q = request.query as Record<string, string | undefined>;
    const stats = q.include_stats === 'true';
    /**
     * The list as filtered, before paging. `search` reads the batch's name and description and the dates are the
     * batch's own; the other filters are about pictures: the batch holds a live one that matches all of them.
     */
    const matching = () => {
      let query = db.selectFrom('batches_batch').where('organization_id', '=', orgId);
      if (q.search) {
        const pattern = likePattern(q.search);
        query = query.where(
          sql<boolean>`(name like ${pattern} escape '\\' or description like ${pattern} escape '\\')`,
        );
      }
      for (const [op, text] of createdBounds(q))
        query = query.where(sql<boolean>`created_at ${sql.raw(op)} ${text}`);
      const pictures = pictureFilters(q);
      if (pictures.length) {
        let images = db
          .selectFrom('images_image')
          .select('id')
          .where('organization_id', '=', orgId)
          .where('is_deleted', '=', 0);
        for (const f of pictures) images = images.where(f);
        query = query.where(
          'id',
          'in',
          db.selectFrom('batches_batchimage').select('batch_id').where('image_id', 'in', images),
        );
      }
      return query;
    };
    const page = await paginate<BatchRow>(request, async ({ reverse, position, offset, limit }) => {
      let query = matching().selectAll();
      if (position !== null) query = query.where('created_at', reverse ? '>' : '<', position);
      return query
        .orderBy('created_at', reverse ? 'asc' : 'desc')
        .orderBy('id', reverse ? 'asc' : 'desc')
        .offset(offset)
        .limit(limit)
        .execute();
    });
    const results = [];
    for (const row of page.rows) {
      let extra = {};
      if (stats) {
        // `Max("processing_jobs__completed_at")` and `Count("processing_jobs__output_images", filter=status in
        // completed, partial)`, as the annotate gives them.
        const last = await db
          .selectFrom('processing_processingjob')
          .select((eb) => eb.fn.max('completed_at').as('at'))
          .where('batch_id', '=', row.id)
          .executeTakeFirst();
        const processed = await db
          .selectFrom('images_outputimage as o')
          .innerJoin('processing_processingjob as j', 'j.id', 'o.job_id')
          .select((eb) => eb.fn.countAll<number>().as('n'))
          .where('j.batch_id', '=', row.id)
          .where('j.status', 'in', ['completed', 'partial'])
          .executeTakeFirstOrThrow();
        extra = {
          last_run_at: apiDate((last?.at as string | null | undefined) ?? null),
          total_processed: Number(processed.n),
        };
      }
      results.push(await batchJson(db, row, extra));
    }
    const count =
      q.include_count === 'true'
        ? {
            count: Number(
              (
                await matching()
                  .select((eb) => eb.fn.countAll<number>().as('n'))
                  .executeTakeFirstOrThrow()
              ).n,
            ),
          }
        : {};
    return { ...count, next: page.next, previous: page.previous, results };
  });

  app.post('/api/v1/batches/', { preHandler: guards }, async (request, reply) => {
    const data = parse(BatchBody, request.body);
    const at = nowDb(ctx.library);
    const row: BatchRow = {
      id: newId(),
      name: data.name,
      description: data.description ?? '',
      image_count: 0,
      created_at: at,
      updated_at: at,
      created_by_id: request.principal!.userId,
      organization_id: orgOf(request),
    };
    await db.insertInto('batches_batch').values(row).execute();
    ctx.deps.log(
      `Batch ${uuidOut(row.id)} created by user ${row.created_by_id} in org ${row.organization_id}`,
    );
    return reply.code(201).send(await batchJson(db, row));
  });

  // ---- detail -------------------------------------------------------------------------------------------

  type WithId = FastifyRequest<{ Params: { id: string } }>;

  app.get<{ Params: { id: string } }>(
    '/api/v1/batches/:id/',
    { preHandler: guards },
    async (request: WithId) => {
      const batch = await findBatch(request, request.params.id);
      const memberships = await liveBatchImages(db, batch.id)
        .selectAll('bi')
        .orderBy('bi.order')
        .orderBy('bi.added_at')
        .orderBy('bi.id')
        .limit(DETAIL_IMAGES)
        .execute();
      return batchJson(db, batch, {
        images: await membershipsJson(request, memberships),
      });
    },
  );

  app.patch<{ Params: { id: string } }>(
    '/api/v1/batches/:id/',
    { preHandler: guards },
    async (request: WithId) => {
      const batch = await findBatch(request, request.params.id);
      const data = parse(BatchBody.partial(), request.body);
      const changed: BatchRow = {
        ...batch,
        name: data.name ?? batch.name,
        description: data.description ?? batch.description,
        updated_at: nowDb(ctx.library),
      };
      await db
        .updateTable('batches_batch')
        .set({
          name: changed.name,
          description: changed.description,
          updated_at: changed.updated_at,
        })
        .where('id', '=', batch.id)
        .where('organization_id', '=', orgOf(request))
        .execute();
      return batchJson(db, changed);
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/batches/:id/',
    { preHandler: guards },
    async (request: WithId, reply: FastifyReply) => {
      const batch = await findBatch(request, request.params.id);
      // The memberships go with it (CASCADE); its jobs keep their options and lose the batch (SET_NULL).
      await tx(db, async (trx) => {
        await trx.deleteFrom('batches_batchimage').where('batch_id', '=', batch.id).execute();
        await trx
          .updateTable('processing_processingjob')
          .set({ batch_id: null })
          .where('batch_id', '=', batch.id)
          .execute();
        await trx
          .deleteFrom('batches_batch')
          .where('id', '=', batch.id)
          .where('organization_id', '=', orgOf(request))
          .execute();
      });
      return reply.code(204).send();
    },
  );

  // ---- images -------------------------------------------------------------------------------------------

  type Membership = { id: number; order: number; added_at: string; image_id: string };

  /** `{id, image, order, added_at}` with the image as the image list shows it. */
  async function membershipsJson(request: FastifyRequest, rows: readonly Membership[]) {
    if (rows.length === 0) return [];
    const images = await db
      .selectFrom('images_image')
      .selectAll()
      .where(
        'id',
        'in',
        rows.map((r) => r.image_id),
      )
      .execute();
    const byId = new Map<string, ImageRow>(images.map((i) => [i.id, i]));
    const ordered = rows.map((r) => byId.get(r.image_id)!);
    const json = await imagesJson(ctx.library, request, ordered);
    return rows.map((r, i) => ({
      id: r.id,
      image: json[i],
      order: r.order,
      added_at: apiDate(r.added_at),
    }));
  }

  app.get<{ Params: { id: string } }>(
    '/api/v1/batches/:id/images/',
    { preHandler: guards },
    async (request: WithId) => {
      const batch = await findBatch(request, request.params.id);
      // BatchImagePagination: a cursor on `-added_at, -id`; the shared pager keys on `created_at`.
      const page = await paginate<Membership & { created_at: string }>(
        request,
        async ({ reverse, position, offset, limit }) => {
          let query = liveBatchImages(db, batch.id).select([
            'bi.id',
            'bi.order',
            'bi.added_at',
            'bi.image_id',
            'bi.added_at as created_at',
          ]);
          if (position !== null) query = query.where('bi.added_at', reverse ? '>' : '<', position);
          return query
            .orderBy('bi.added_at', reverse ? 'asc' : 'desc')
            .orderBy('bi.id', reverse ? 'asc' : 'desc')
            .offset(offset)
            .limit(limit)
            .execute();
        },
      );
      return {
        next: page.next,
        previous: page.previous,
        results: await membershipsJson(request, page.rows),
      };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/batches/:id/images/',
    { preHandler: guards },
    async (request: WithId) => {
      const batch = await findBatch(request, request.params.id);
      const ids = imageIdsOf(request.body);
      const orgId = orgOf(request);
      await batchSeams.afterLoad?.();
      const outcome = await tx(db, async (trx) => {
        // Inside one write transaction (SQLite's BEGIN IMMEDIATE is the lock): the memberships, the highest order and
        // the count are read after any other add's or removal's commit.
        if (!(await lockBatch(trx, batch, orgId))) return null;
        // The organization's live images among them, newest first (-created_at).
        // (the id lists come from the request: chunked, then put in the one order the statement would have given)
        const images = (
          await inChunks(ids, (chunk) =>
            trx
              .selectFrom('images_image')
              .select(['id', 'created_at'])
              .where('id', 'in', chunk)
              .where('organization_id', '=', orgId)
              .where('is_deleted', '=', 0)
              .execute(),
          )
        ).sort(newestFirst);
        const existing = new Set(
          (
            await inChunks(
              images.map((i) => i.id),
              (chunk) =>
                trx
                  .selectFrom('batches_batchimage')
                  .select('image_id')
                  .where('batch_id', '=', batch.id)
                  .where('image_id', 'in', chunk)
                  .execute(),
            )
          ).map((r) => r.image_id),
        );
        const { highest } = await trx
          .selectFrom('batches_batchimage')
          .select((eb) => eb.fn.max('order').as('highest'))
          .where('batch_id', '=', batch.id)
          .executeTakeFirstOrThrow();
        // The next order is the highest plus one, never the count: after a removal the count repeats an order in use.
        const next = highest === null || highest === undefined ? 0 : Number(highest) + 1;
        const created = images
          .filter((i) => !existing.has(i.id))
          .map((i, n) => ({ image_id: i.id, order: next + n }));
        if (created.length) {
          const at = nowDb(ctx.library);
          await eachChunk(
            created,
            (chunk) =>
              trx
                .insertInto('batches_batchimage')
                .values(chunk.map((c) => ({ ...c, batch_id: batch.id, added_at: at })))
                .execute()
                .then(() => 0),
            rowsPerInsert(4),
          );
          return { added: created.length, image_count: await updateImageCount(trx, batch.id) };
        }
        return { added: 0, image_count: await liveImageCount(trx, batch.id) };
      });
      if (outcome === null) throw new HttpError(404, null, BATCH_GONE);
      return outcome;
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/batches/:id/images/',
    { preHandler: guards },
    async (request: WithId) => {
      const batch = await findBatch(request, request.params.id);
      const ids = imageIdsOf(request.body);
      const orgId = orgOf(request);
      await batchSeams.afterLoad?.();
      const outcome = await tx(db, async (trx) => {
        if (!(await lockBatch(trx, batch, orgId))) return null;
        const removed = await eachChunk(ids, async (chunk) =>
          Number(
            (
              await trx
                .deleteFrom('batches_batchimage')
                .where('batch_id', '=', batch.id)
                .where('image_id', 'in', chunk)
                .executeTakeFirst()
            ).numDeletedRows,
          ),
        );
        return {
          removed,
          image_count: removed
            ? await updateImageCount(trx, batch.id)
            : await liveImageCount(trx, batch.id),
        };
      });
      if (outcome === null) throw new HttpError(404, null, BATCH_GONE);
      return outcome;
    },
  );

  // ---- duplicate and runs -------------------------------------------------------------------------------

  app.post<{ Params: { id: string } }>(
    '/api/v1/batches/:id/duplicate/',
    { preHandler: guards },
    async (request: WithId, reply: FastifyReply) => {
      const source = await findBatch(request, request.params.id);
      // The name is whatever was sent, stored as text (`jsonText`). A body that is not an object, and a null name, are
      // refused (accepted.json A-J10).
      const body = parse(z.looseObject({}), request.body === undefined ? {} : request.body);
      const name = 'name' in body ? jsonText(body.name) : `${source.name} (copy)`;
      if (name === null) throw new FieldErrors({ name: ['This field may not be null.'] });
      const memberships = await liveBatchImages(db, source.id)
        .select('bi.image_id')
        .orderBy('bi.order')
        .orderBy('bi.added_at')
        .orderBy('bi.id')
        .execute();
      const at = nowDb(ctx.library);
      const copy: BatchRow = {
        id: newId(),
        name,
        description: source.description,
        image_count: 0,
        created_at: at,
        updated_at: at,
        created_by_id: request.principal!.userId,
        organization_id: orgOf(request),
      };
      await tx(db, async (trx) => {
        await trx.insertInto('batches_batch').values(copy).execute();
        if (memberships.length) {
          // Numbered afresh in the source's order: copying `order` would copy any tie.
          const numbered = memberships.map((m, position) => ({
            batch_id: copy.id,
            image_id: m.image_id,
            order: position,
            added_at: at,
          }));
          await eachChunk(
            numbered,
            (chunk) =>
              trx
                .insertInto('batches_batchimage')
                .values(chunk)
                .execute()
                .then(() => 0),
            rowsPerInsert(4),
          );
          copy.image_count = await updateImageCount(trx, copy.id);
        }
      });
      ctx.deps.log(
        `Batch ${uuidOut(source.id)} duplicated as ${uuidOut(copy.id)} by user ${copy.created_by_id}`,
      );
      return reply.code(201).send(await batchJson(db, copy));
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/batches/:id/runs/',
    { preHandler: guards },
    async (request: WithId) => {
      const batch = await findBatch(request, request.params.id);
      const jobs = await db
        .selectFrom('processing_processingjob')
        .selectAll()
        .where('batch_id', '=', batch.id)
        .orderBy('created_at', 'desc')
        .limit(RUNS)
        .execute();
      if (jobs.length === 0) return [];
      const counts = await db
        .selectFrom('images_outputimage')
        .select(['job_id', (eb) => eb.fn.countAll<number>().as('n')])
        .where(
          'job_id',
          'in',
          jobs.map((j) => j.id),
        )
        .groupBy('job_id')
        .execute();
      const countBy = new Map(counts.map((c) => [c.job_id, Number(c.n)]));
      const names = await jobNames(db, jobs);
      return jobs.map((job) => batchRunJson(job, names, countBy.get(job.id) ?? 0));
    },
  );
}
