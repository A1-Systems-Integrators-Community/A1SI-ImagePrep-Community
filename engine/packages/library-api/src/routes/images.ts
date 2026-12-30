// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// /images/: list, detail, update, soft delete, bulk actions, outputs, history, batches of an image.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { sql } from 'kysely';
import { z } from 'zod';
import { HttpError, coerceChar, coerceInt } from '@imageprep/contract';
import { tx } from '@imageprep/db';
import { FieldErrors, notFound, parse, requireOrg, requireSession } from '@imageprep/http';
import { apiDate, bodyUuid, nowDb, pathUuid, uuidOut, type LibraryContext } from '../format.js';
import { displayNameField, queueMissing } from '../ingest.js';
import { createdBounds, likePattern, pictureFilters, type ImageFilter } from '../filters.js';
import { liveImageCount } from '../batch-members.js';
import { paginate } from '../pagination.js';
import { cutoff } from '../retention.js';
import { lostDeleted, undelete } from '../undelete.js';
import { historyJson, imagesJson, outputJson, type ImageRow } from '../serialize.js';
import { bodyOf } from './tags-folders.js';

const UpdateBody = z.object({
  notes: coerceChar({ blank: true }).optional(),
  tag_ids: z.array(coerceInt()).optional(),
  filename: displayNameField(255).optional(),
  folder_id: z.unknown().optional(),
});

export function registerImages(app: FastifyInstance, ctx: LibraryContext): void {
  const { db } = ctx.deps;
  const guards = [requireSession(ctx.deps), requireOrg(ctx.deps)];
  const orgOf = (request: FastifyRequest) => request.org!.id;

  const imageById = async (
    request: FastifyRequest,
    raw: string,
    deleted = false,
  ): Promise<ImageRow> => {
    const id = pathUuid(raw);
    const row =
      id === null
        ? undefined
        : await db
            .selectFrom('images_image')
            .selectAll()
            .where('id', '=', id)
            .where('organization_id', '=', orgOf(request))
            .where('is_deleted', '=', deleted ? 1 : 0)
            .executeTakeFirst();
    if (!row) throw notFound();
    return row;
  };
  const liveImage = async (request: FastifyRequest, raw: string): Promise<ImageRow> => {
    const id = pathUuid(raw);
    const row =
      id === null
        ? undefined
        : await db
            .selectFrom('images_image')
            .selectAll()
            .where('id', '=', id)
            .where('organization_id', '=', orgOf(request))
            .where('is_deleted', '=', 0)
            .executeTakeFirst();
    if (!row) throw new HttpError(404, null, 'Image not found.');
    return row;
  };
  const wantsDeleted = (request: FastifyRequest) =>
    (request.query as Record<string, string | undefined>).is_deleted === 'true';

  // ---- list --------------------------------------------------------------------------------------------
  app.get('/api/v1/images/', { preHandler: guards }, async (request) => {
    const q = request.query as Record<string, string | undefined>;
    const orgId = orgOf(request);
    const deleted = q.is_deleted === 'true' ? 1 : 0;
    const filters: ImageFilter[] = pictureFilters(q);
    // The deleted list is what can still be restored: one past its 30 days only waits for the purge, and one whose
    // file is gone has nothing behind it.
    if (deleted) {
      const now = ctx.deps.clock.now();
      const limit = cutoff(now);
      filters.push((eb) => sql<boolean>`${eb.ref('deleted_at')} > ${limit}`);
      const lost = JSON.stringify(
        await lostDeleted(db, ctx.files, ctx.deps.log, now, 'images_image', orgId),
      );
      filters.push(
        (eb) => sql<boolean>`${eb.ref('id')} not in (select value from json_each(${lost}))`,
      );
    }
    for (const [op, text] of createdBounds(q))
      filters.push((eb) => sql<boolean>`${eb.ref('created_at')} ${sql.raw(op)} ${text}`);
    if (q.search) {
      const pattern = likePattern(q.search);
      filters.push(
        (eb) =>
          sql<boolean>`(${eb.ref('filename')} like ${pattern} escape '\\' or ${eb.ref('notes')} like ${pattern} escape '\\' or ${eb.ref('id')} in (select it.image_id from images_image_tags it join images_tag t on t.id = it.tag_id where t.name like ${pattern} escape '\\'))`,
      );
    }
    if (q.folder === 'null' || q.folder === 'root')
      filters.push((eb) => sql<boolean>`${eb.ref('folder_id')} is null`);
    else if (q.folder) {
      const id = bodyUuid(q.folder);
      filters.push((eb) =>
        id === null ? sql<boolean>`0` : sql<boolean>`${eb.ref('folder_id')} = ${id}`,
      );
    }
    for (const [name, filter] of ctx.parts.flatMap((p) => Object.entries(p.imageFilters ?? {}))) {
      const value = q[name];
      if (value) filters.push((eb) => sql<boolean>`${filter(value, eb)}`);
    }
    /** The list as filtered, before paging: what a page is cut from and what `count` counts. */
    const matching = () => {
      let query = db
        .selectFrom('images_image')
        .where('organization_id', '=', orgId)
        .where('is_deleted', '=', deleted);
      for (const f of filters) query = query.where(f);
      return query;
    };
    const page = await paginate<ImageRow>(request, async ({ reverse, position, offset, limit }) => {
      let query = matching().selectAll();
      if (position !== null) query = query.where('created_at', reverse ? '>' : '<', position);
      return query
        .orderBy('created_at', reverse ? 'asc' : 'desc')
        .orderBy('id', reverse ? 'asc' : 'desc')
        .offset(offset)
        .limit(limit)
        .execute();
    });
    return {
      // Only when asked (`include_count=true`): a cursor page says nothing of how long the list is.
      ...(q.include_count === 'true'
        ? {
            count: Number(
              (
                await matching()
                  .select((eb) => eb.fn.countAll<number>().as('n'))
                  .executeTakeFirstOrThrow()
              ).n,
            ),
          }
        : {}),
      next: page.next,
      previous: page.previous,
      results: await imagesJson(ctx, request, page.rows),
    };
  });

  // ---- detail ------------------------------------------------------------------------------------------
  app.get<{ Params: { id: string } }>(
    '/api/v1/images/:id/',
    { preHandler: guards },
    async (request) => {
      const row = await imageById(request, request.params.id, wantsDeleted(request));
      const [json] = await imagesJson(ctx, request, [row]);
      const outputs = await db
        .selectFrom('images_outputimage')
        .selectAll()
        .where('source_id', '=', row.id)
        .where('kind', '=', 'variant')
        .orderBy('created_at', 'desc')
        .execute();
      const history = await db
        .selectFrom('processing_processinghistory')
        .selectAll()
        .where('image_id', '=', row.id)
        .orderBy('created_at', 'desc')
        .limit(50)
        .execute();
      return {
        ...json,
        outputs: await Promise.all(outputs.map((o) => outputJson(ctx, request, o))),
        processing_history: history.map(historyJson),
      };
    },
  );

  // ---- update ------------------------------------------------------------------------------------------
  app.patch<{ Params: { id: string } }>(
    '/api/v1/images/:id/',
    { preHandler: guards },
    async (request) => {
      const row = await imageById(request, request.params.id, wantsDeleted(request));
      const orgId = orgOf(request);
      const data = parse(UpdateBody, request.body);
      if (
        data.filename !== undefined &&
        (data.filename.includes('/') || data.filename.includes('\\'))
      ) {
        throw new HttpError(400, null, 'Filename must not contain path separators.');
      }
      // A folder named in the body: its form is checked first; whether it exists is read in the transaction that sets
      // it, so a folder deleted meanwhile cannot be set (the foreign key is the last word, the 400 the answer).
      let folderId: string | null | undefined;
      if (data.folder_id !== undefined) {
        if (data.folder_id === null || data.folder_id === '') folderId = null;
        else {
          folderId = bodyUuid(data.folder_id);
          if (folderId === null) throw new FieldErrors({ folder_id: ['Must be a valid UUID.'] });
        }
      }
      // the whole change or none of it (a tag deleted meanwhile rolls it back)
      const patch: { filename?: string; notes?: string; folder_id?: string | null } = {};
      if (data.filename !== undefined) patch.filename = data.filename;
      if (data.notes !== undefined) patch.notes = data.notes;
      await tx(db, async (trx) => {
        if (folderId !== undefined && folderId !== null) {
          const found = await trx
            .selectFrom('images_folder')
            .select('id')
            .where('id', '=', folderId)
            .where('organization_id', '=', orgId)
            .executeTakeFirst();
          if (!found) throw new HttpError(400, null, 'Folder not found.');
        }
        if (folderId !== undefined) patch.folder_id = folderId;
        if (Object.keys(patch).length) {
          await trx
            .updateTable('images_image')
            .set(patch)
            .where('id', '=', row.id)
            .where('organization_id', '=', orgId)
            .execute();
        }
        if (data.tag_ids !== undefined) {
          const valid = data.tag_ids.length
            ? (
                await trx
                  .selectFrom('images_tag')
                  .select('id')
                  .where('id', 'in', data.tag_ids)
                  .where('organization_id', '=', orgId)
                  .execute()
              ).map((t) => t.id)
            : [];
          await trx.deleteFrom('images_image_tags').where('image_id', '=', row.id).execute();
          if (valid.length) {
            await trx
              .insertInto('images_image_tags')
              .values(valid.map((tag_id) => ({ image_id: row.id, tag_id })))
              .execute();
          }
        }
      });
      const fresh = await db
        .selectFrom('images_image')
        .selectAll()
        .where('id', '=', row.id)
        .executeTakeFirstOrThrow();
      return (await imagesJson(ctx, request, [fresh]))[0];
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/images/:id/',
    { preHandler: guards },
    async (request, reply) => {
      const row = await imageById(request, request.params.id, wantsDeleted(request));
      if (row.is_deleted === 0) {
        await db
          .updateTable('images_image')
          .set({ is_deleted: 1, deleted_at: nowDb(ctx) })
          .where('id', '=', row.id)
          .where('organization_id', '=', orgOf(request))
          .execute();
        ctx.deps.log(`Image ${uuidOut(row.id)} soft-deleted`);
      }
      return reply.code(204).send();
    },
  );

  // ---- bulk --------------------------------------------------------------------------------------------
  const hexIds = (value: unknown): string[] =>
    (Array.isArray(value) ? value : []).map(bodyUuid).filter((v): v is string => v !== null);

  app.post('/api/v1/images/bulk-tag/', { preHandler: guards }, async (request) => {
    const body = bodyOf(request);
    const imageIds = body.image_ids;
    const tagIds = body.tag_ids;
    if (!Array.isArray(imageIds) || !imageIds.length || !Array.isArray(tagIds) || !tagIds.length) {
      throw new HttpError(400, null, 'Both image_ids and tag_ids are required.');
    }
    if (imageIds.length > 500)
      throw new HttpError(400, null, 'Cannot bulk-tag more than 500 images at once.');
    const orgId = orgOf(request);
    const wantedTags = tagIds.filter((t): t is number => Number.isInteger(t));
    const tags = wantedTags.length
      ? await db
          .selectFrom('images_tag')
          .select('id')
          .where('id', 'in', wantedTags)
          .where('organization_id', '=', orgId)
          .execute()
      : [];
    if (tags.length !== tagIds.length) {
      throw new HttpError(400, null, 'One or more tag IDs are invalid for this organization.');
    }
    const ids = hexIds(imageIds);
    const images = ids.length
      ? await db
          .selectFrom('images_image')
          .select('id')
          .where('id', 'in', ids)
          .where('organization_id', '=', orgId)
          .where('is_deleted', '=', 0)
          .execute()
      : [];
    for (const image of images) {
      const have = await db
        .selectFrom('images_image_tags')
        .select('tag_id')
        .where('image_id', '=', image.id)
        .execute();
      const haveSet = new Set(have.map((h) => h.tag_id));
      const missing = tags.filter((t) => !haveSet.has(t.id));
      if (missing.length)
        await db
          .insertInto('images_image_tags')
          .values(missing.map((t) => ({ image_id: image.id, tag_id: t.id })))
          .execute();
    }
    return { detail: `Tags applied to ${images.length} images.`, updated_count: images.length };
  });

  app.post('/api/v1/images/bulk-delete/', { preHandler: guards }, async (request) => {
    const imageIds = bodyOf(request).image_ids;
    if (!Array.isArray(imageIds) || !imageIds.length)
      throw new HttpError(400, null, 'image_ids is required.');
    if (imageIds.length > 500)
      throw new HttpError(400, null, 'Cannot bulk-delete more than 500 images at once.');
    const ids = hexIds(imageIds);
    const result = ids.length
      ? await db
          .updateTable('images_image')
          .set({ is_deleted: 1, deleted_at: nowDb(ctx) })
          .where('id', 'in', ids)
          .where('organization_id', '=', orgOf(request))
          .where('is_deleted', '=', 0)
          .executeTakeFirst()
      : { numUpdatedRows: 0n };
    const count = Number(result.numUpdatedRows);
    return { detail: `${count} images deleted.`, deleted_count: count };
  });

  app.post('/api/v1/images/bulk-restore/', { preHandler: guards }, async (request) => {
    const imageIds = bodyOf(request).image_ids;
    if (!Array.isArray(imageIds) || !imageIds.length)
      throw new HttpError(400, null, 'image_ids is required.');
    if (imageIds.length > 500)
      throw new HttpError(400, null, 'Cannot bulk-restore more than 500 images at once.');
    const orgId = orgOf(request);
    const restored = await undelete(
      db,
      ctx.files,
      ctx.deps.log,
      ctx.deps.clock.now(),
      'images_image',
      orgId,
      hexIds(imageIds),
    );
    await queueMissing(ctx, orgId, restored);
    return { detail: `${restored.length} images restored.`, restored_count: restored.length };
  });

  app.post('/api/v1/images/bulk-move/', { preHandler: guards }, async (request) => {
    const body = bodyOf(request);
    if (!Array.isArray(body.image_ids) || !body.image_ids.length)
      throw new HttpError(400, null, 'image_ids required.');
    const orgId = orgOf(request);
    let folder: string | null = null;
    if (body.folder_id) {
      const id = bodyUuid(body.folder_id);
      const found =
        id === null
          ? undefined
          : await db
              .selectFrom('images_folder')
              .select('id')
              .where('id', '=', id)
              .where('organization_id', '=', orgId)
              .executeTakeFirst();
      if (!found) throw new HttpError(404, null, 'Folder not found.');
      folder = found.id;
    }
    const ids = hexIds(body.image_ids);
    const result = ids.length
      ? await db
          .updateTable('images_image')
          .set({ folder_id: folder })
          .where('id', 'in', ids)
          .where('organization_id', '=', orgId)
          .where('is_deleted', '=', 0)
          .executeTakeFirst()
      : { numUpdatedRows: 0n };
    return {
      moved: Number(result.numUpdatedRows),
      folder_id: body.folder_id ? String(body.folder_id) : null,
    };
  });

  // ---- outputs, history, batches ---------------------------------------------------------------------------
  app.get<{ Params: { id: string } }>(
    '/api/v1/images/:id/outputs/',
    { preHandler: guards },
    async (request) => {
      const image = await liveImage(request, request.params.id);
      const rows = await db
        .selectFrom('images_outputimage')
        .selectAll()
        .where('source_id', '=', image.id)
        .where('kind', '=', 'variant')
        .orderBy('created_at', 'desc')
        .execute();
      return Promise.all(rows.map((o) => outputJson(ctx, request, o)));
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/images/:id/history/',
    { preHandler: guards },
    async (request) => {
      const image = await liveImage(request, request.params.id);
      const rows = await db
        .selectFrom('processing_processinghistory')
        .selectAll()
        .where('image_id', '=', image.id)
        .orderBy('created_at', 'desc')
        .limit(100)
        .execute();
      return rows.map(historyJson);
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/images/:id/batches/',
    { preHandler: guards },
    async (request) => {
      const image = await liveImage(request, request.params.id);
      const rows = await db
        .selectFrom('batches_batch as b')
        .leftJoin('auth_user as u', 'u.id', 'b.created_by_id')
        .select([
          'b.id',
          'b.organization_id',
          'b.created_by_id',
          'u.username',
          'b.name',
          'b.description',
          'b.created_at',
          'b.updated_at',
        ])
        .where('b.organization_id', '=', orgOf(request))
        .where(
          'b.id',
          'in',
          db.selectFrom('batches_batchimage').select('batch_id').where('image_id', '=', image.id),
        )
        .orderBy('b.created_at', 'desc')
        .execute();
      return Promise.all(
        rows.map(async (b) => ({
          id: uuidOut(b.id),
          organization: b.organization_id,
          created_by: b.created_by_id,
          created_by_username: b.username ?? null,
          name: b.name,
          description: b.description,
          image_count: await liveImageCount(db, b.id),
          created_at: apiDate(b.created_at),
          updated_at: apiDate(b.updated_at),
        })),
      );
    },
  );
}
