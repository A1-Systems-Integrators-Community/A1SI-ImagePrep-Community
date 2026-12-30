// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// /tags/ and /folders/. Every query filters on the active organization,
// and a parent folder named in a body is checked against it.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { HttpError, coerceChar } from '@imageprep/contract';
import { tx, type Database } from '@imageprep/db';
import { FieldErrors, notFound, parse, requireOrg, requireSession } from '@imageprep/http';
import { bodyUuid, isRecord, newId, nowDb, pathUuid, type LibraryContext } from '../format.js';
import { cleanDisplayName, displayNameField } from '../ingest.js';
import { folderJson, tagJson, type FolderRow } from '../serialize.js';

const HEX_COLOUR = /^#[0-9A-Fa-f]{6}$/;
const COLOUR_MESSAGE = 'Must be a valid hex color (e.g. #FF5733)';

const TagBody = z.object({
  name: displayNameField(100),
  color: coerceChar({ max: 7 })
    .refine((v) => HEX_COLOUR.test(v), { message: COLOUR_MESSAGE })
    .optional(),
});

export const bodyOf = (request: FastifyRequest): Record<string, unknown> =>
  isRecord(request.body) ? request.body : {};

export function registerTagsAndFolders(app: FastifyInstance, ctx: LibraryContext): void {
  const { db } = ctx.deps;
  const guards = [requireSession(ctx.deps), requireOrg(ctx.deps)];
  const orgOf = (request: FastifyRequest) => request.org!.id;

  // ---- tags ---------------------------------------------------------------------------------------------
  const findTag = async (request: FastifyRequest, raw: string) => {
    const id = /^[0-9]+$/.test(raw) ? Number(raw) : null;
    const row =
      id === null
        ? undefined
        : await db
            .selectFrom('images_tag')
            .selectAll()
            .where('id', '=', id)
            .where('organization_id', '=', orgOf(request))
            .executeTakeFirst();
    if (!row) throw notFound();
    return row;
  };
  const taken = async (orgId: number, name: string, except?: number) => {
    let q = db
      .selectFrom('images_tag')
      .select('id')
      .where('organization_id', '=', orgId)
      .where('name', '=', name);
    if (except !== undefined) q = q.where('id', '!=', except);
    if (await q.executeTakeFirst()) {
      throw new FieldErrors({ name: ['A tag with this name already exists.'] });
    }
  };

  app.get('/api/v1/tags/', { preHandler: guards }, async (request) => {
    const rows = await db
      .selectFrom('images_tag')
      .selectAll()
      .where('organization_id', '=', orgOf(request))
      .orderBy('name')
      .execute();
    return rows.map(tagJson);
  });
  app.post('/api/v1/tags/', { preHandler: guards }, async (request, reply) => {
    const data = parse(TagBody, request.body);
    await taken(orgOf(request), data.name);
    const row = await db
      .insertInto('images_tag')
      .values({ name: data.name, color: data.color ?? '#6B7280', organization_id: orgOf(request) })
      .returningAll()
      .executeTakeFirstOrThrow();
    return reply.code(201).send(tagJson(row));
  });
  app.get<{ Params: { id: string } }>(
    '/api/v1/tags/:id/',
    { preHandler: guards },
    async (request) => tagJson(await findTag(request, request.params.id)),
  );
  app.patch<{ Params: { id: string } }>(
    '/api/v1/tags/:id/',
    { preHandler: guards },
    async (request) => {
      const tag = await findTag(request, request.params.id);
      const data = parse(TagBody.partial(), request.body);
      if (data.name !== undefined) await taken(orgOf(request), data.name, tag.id);
      const row = await db
        .updateTable('images_tag')
        .set({ name: data.name ?? tag.name, color: data.color ?? tag.color })
        .where('id', '=', tag.id)
        .where('organization_id', '=', orgOf(request))
        .returningAll()
        .executeTakeFirstOrThrow();
      return tagJson(row);
    },
  );
  app.delete<{ Params: { id: string } }>(
    '/api/v1/tags/:id/',
    { preHandler: guards },
    async (request, reply) => {
      const tag = await findTag(request, request.params.id);
      await db.deleteFrom('images_image_tags').where('tag_id', '=', tag.id).execute();
      await db
        .deleteFrom('images_tag')
        .where('id', '=', tag.id)
        .where('organization_id', '=', orgOf(request))
        .execute();
      return reply.code(204).send();
    },
  );

  // ---- folders ------------------------------------------------------------------------------------------
  const FolderBody = z.object({
    name: displayNameField(255),
    parent: z.unknown().optional(),
  });

  const folderIn = async (orgId: number, id: string) =>
    db
      .selectFrom('images_folder')
      .selectAll()
      .where('id', '=', id)
      .where('organization_id', '=', orgId)
      .executeTakeFirst();

  const findFolder = async (request: FastifyRequest, raw: string): Promise<FolderRow> => {
    const id = pathUuid(raw);
    const row = id === null ? undefined : await folderIn(orgOf(request), id);
    if (!row) throw notFound();
    return row;
  };

  /** A `parent` body value: null, or a folder of this organization (looked up inside the organization). */
  const parentFrom = async (orgId: number, value: unknown): Promise<string | null> => {
    if (value === null || value === undefined) return null;
    const id = bodyUuid(value);
    if (id === null) throw new FieldErrors({ parent: ['Must be a valid UUID.'] });
    if (!(await folderIn(orgId, id))) {
      throw new FieldErrors({ parent: [`Invalid pk "${String(value)}" - object does not exist.`] });
    }
    return id;
  };

  /** `unique_folder_name_in_parent`: a name is unique among the folders of one parent. Under no parent (the root) the
   *  unique constraint never fires (NULLs are distinct), so two root folders may share a name. */
  const siblingTaken = async (
    q0: Kysely<Database>,
    orgId: number,
    parent: string | null,
    name: string,
    except?: string,
  ) => {
    if (parent === null) return;
    let q = q0
      .selectFrom('images_folder')
      .select('id')
      .where('organization_id', '=', orgId)
      .where('name', '=', name)
      .where('parent_id', '=', parent);
    if (except) q = q.where('id', '!=', except);
    if (await q.executeTakeFirst()) {
      throw new FieldErrors({ name: ['A folder with this name already exists here.'] });
    }
  };

  const insertFolder = async (
    q: Kysely<Database>,
    orgId: number,
    userId: number,
    name: string,
    parent: string | null,
  ) => {
    await siblingTaken(q, orgId, parent, name);
    const now = nowDb(ctx);
    return q
      .insertInto('images_folder')
      .values({
        id: newId(),
        name,
        parent_id: parent,
        organization_id: orgId,
        created_by_id: userId,
        created_at: now,
        updated_at: now,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
  };

  /** Whether `candidate` is `folderId` or lies below it. */
  const isWithin = async (
    orgId: number,
    candidate: string,
    folderIds: Set<string>,
  ): Promise<boolean> => {
    let at: string | null = candidate;
    for (let hops = 0; at !== null && hops < 10_000; hops++) {
      if (folderIds.has(at)) return true;
      const row: { parent_id: string | null } | undefined = await db
        .selectFrom('images_folder')
        .select('parent_id')
        .where('id', '=', at)
        .where('organization_id', '=', orgId)
        .executeTakeFirst();
      at = row?.parent_id ?? null;
    }
    return false;
  };

  app.get('/api/v1/folders/', { preHandler: guards }, async (request) => {
    const parent = (request.query as Record<string, string | undefined>).parent;
    let q = db
      .selectFrom('images_folder')
      .selectAll()
      .where('organization_id', '=', orgOf(request));
    if (parent === 'null' || parent === 'root') q = q.where('parent_id', 'is', null);
    else if (parent) {
      const id = bodyUuid(parent);
      // A value that is not a UUID matches nothing.
      q = q.where('parent_id', '=', id ?? 'no-such-folder');
    }
    const rows = await q.orderBy('name').execute();
    return Promise.all(rows.map((r) => folderJson(ctx, r)));
  });
  app.post('/api/v1/folders/', { preHandler: guards }, async (request, reply) => {
    const data = parse(FolderBody, request.body);
    const orgId = orgOf(request);
    const parent = await parentFrom(orgId, data.parent);
    const row = await tx(db, (trx) =>
      insertFolder(trx, orgId, request.principal!.userId, data.name, parent),
    );
    return reply.code(201).send(await folderJson(ctx, row));
  });
  app.get<{ Params: { id: string } }>(
    '/api/v1/folders/:id/',
    { preHandler: guards },
    async (request) => folderJson(ctx, await findFolder(request, request.params.id)),
  );
  app.patch<{ Params: { id: string } }>(
    '/api/v1/folders/:id/',
    { preHandler: guards },
    async (request) => {
      const folder = await findFolder(request, request.params.id);
      const data = parse(FolderBody.partial(), request.body);
      const orgId = orgOf(request);
      const body = bodyOf(request);
      let parent = folder.parent_id;
      if ('parent' in body) {
        parent = await parentFrom(orgId, data.parent);
        if (parent !== null && (await isWithin(orgId, parent, new Set([folder.id])))) {
          throw new FieldErrors({
            parent: ['A folder cannot be its own parent or inside itself.'],
          });
        }
      }
      const name = data.name ?? folder.name;
      await siblingTaken(db, orgId, parent, name, folder.id);
      const row = await db
        .updateTable('images_folder')
        .set({ name, parent_id: parent, updated_at: nowDb(ctx) })
        .where('id', '=', folder.id)
        .where('organization_id', '=', orgId)
        .returningAll()
        .executeTakeFirstOrThrow();
      return folderJson(ctx, row);
    },
  );
  app.delete<{ Params: { id: string } }>(
    '/api/v1/folders/:id/',
    { preHandler: guards },
    async (request, reply) => {
      const folder = await findFolder(request, request.params.id);
      const orgId = orgOf(request);
      // Subfolders go with their parent (CASCADE); images in them lose the folder (SET_NULL). The tree is
      // read in the same transaction that deletes it, so a subfolder made or moved in meanwhile is not left behind.
      await tx(db, async (trx) => {
        const doomed = [folder.id];
        for (let i = 0; i < doomed.length; i++) {
          const kids = await trx
            .selectFrom('images_folder')
            .select('id')
            .where('parent_id', '=', doomed[i]!)
            .where('organization_id', '=', orgId)
            .execute();
          doomed.push(...kids.map((k) => k.id));
        }
        await trx
          .updateTable('images_image')
          .set({ folder_id: null })
          .where('folder_id', 'in', doomed)
          .where('organization_id', '=', orgId)
          .execute();
        for (const id of [...doomed].reverse()) {
          await trx
            .deleteFrom('images_folder')
            .where('id', '=', id)
            .where('organization_id', '=', orgId)
            .execute();
        }
      });
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/folders/:id/move/',
    { preHandler: guards },
    async (request) => {
      const folder = await findFolder(request, request.params.id);
      const orgId = orgOf(request);
      const target = bodyOf(request).parent_id;
      let parent: string | null = null;
      if (target) {
        const id = bodyUuid(target);
        const found = id === null ? undefined : await folderIn(orgId, id);
        if (!found) throw new HttpError(404, null, 'Parent folder not found.');
        if (await isWithin(orgId, found.id, new Set([folder.id]))) {
          throw new HttpError(400, null, 'Cannot move folder into itself or a descendant.');
        }
        parent = found.id;
      }
      await siblingTaken(db, orgId, parent, folder.name, folder.id);
      const row = await db
        .updateTable('images_folder')
        .set({ parent_id: parent, updated_at: nowDb(ctx) })
        .where('id', '=', folder.id)
        .where('organization_id', '=', orgId)
        .returningAll()
        .executeTakeFirstOrThrow();
      return folderJson(ctx, row);
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/folders/:id/duplicate/',
    { preHandler: guards },
    async (request, reply) => {
      const folder = await findFolder(request, request.params.id);
      const body = bodyOf(request);
      // The default name only when the key is absent ("" is stored as "")
      const name = 'name' in body ? cleanDisplayName(String(body.name)) : `${folder.name} (copy)`;
      const row = await tx(db, (trx) =>
        insertFolder(
          trx,
          orgOf(request),
          request.principal!.userId,
          name.slice(0, 255),
          folder.parent_id,
        ),
      );
      return reply.code(201).send(await folderJson(ctx, row));
    },
  );

  const idList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
  const targetParent = async (orgId: number, value: unknown): Promise<string | null> => {
    if (!value) return null;
    const id = bodyUuid(value);
    const found = id === null ? undefined : await folderIn(orgId, id);
    if (!found) throw new HttpError(404, null, 'Parent folder not found.');
    return found.id;
  };

  app.post('/api/v1/folders/bulk-move/', { preHandler: guards }, async (request) => {
    const body = bodyOf(request);
    const ids = idList(body.folder_ids);
    if (ids.length === 0) throw new HttpError(400, null, 'folder_ids required.');
    const orgId = orgOf(request);
    const parent = await targetParent(orgId, body.parent_id);
    const wanted = ids.map(bodyUuid).filter((v): v is string => v !== null);
    if (parent !== null && (await isWithin(orgId, parent, new Set(wanted)))) {
      throw new HttpError(400, null, 'Cannot move folder into itself or a descendant.');
    }
    const moving = wanted.length
      ? await db
          .selectFrom('images_folder')
          .select(['id', 'name'])
          .where('id', 'in', wanted)
          .where('organization_id', '=', orgId)
          .execute()
      : [];
    const names = new Set<string>();
    for (const f of moving) {
      if (names.has(f.name))
        throw new FieldErrors({ name: ['A folder with this name already exists here.'] });
      names.add(f.name);
      await siblingTaken(db, orgId, parent, f.name, f.id);
    }
    const result = wanted.length
      ? await db
          .updateTable('images_folder')
          .set({ parent_id: parent, updated_at: nowDb(ctx) })
          .where('id', 'in', wanted)
          .where('organization_id', '=', orgId)
          .executeTakeFirst()
      : { numUpdatedRows: 0n };
    return {
      moved: Number(result.numUpdatedRows),
      parent_id: body.parent_id ? String(body.parent_id) : null,
    };
  });

  app.post('/api/v1/folders/bulk-copy/', { preHandler: guards }, async (request, reply) => {
    const body = bodyOf(request);
    const ids = idList(body.folder_ids);
    if (ids.length === 0) throw new HttpError(400, null, 'folder_ids required.');
    const orgId = orgOf(request);
    const parent = await targetParent(orgId, body.parent_id);
    const wanted = ids.map(bodyUuid).filter((v): v is string => v !== null);
    const rows = wanted.length
      ? await db
          .selectFrom('images_folder')
          .selectAll()
          .where('id', 'in', wanted)
          .where('organization_id', '=', orgId)
          .orderBy('name')
          .execute()
      : [];
    // all copies or none; the answers are built after the commit
    const made = await tx(db, async (trx) => {
      const out = [];
      for (const f of rows) {
        out.push(
          await insertFolder(
            trx,
            orgId,
            request.principal!.userId,
            `${f.name} (copy)`.slice(0, 255),
            parent,
          ),
        );
      }
      return out;
    });
    const created = [];
    for (const row of made) created.push(await folderJson(ctx, row));
    return reply.code(201).send({ copied: created.length, folders: created });
  });
}
