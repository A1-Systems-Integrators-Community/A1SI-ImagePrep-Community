// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// /presets/: the system presets (read-only) and the organization's
// own. No pagination. The list holds the option-set presets (blank `category`) unless `?category=<c>` or `all` asks
// for the platform size presets; any preset can be fetched by id.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '@imageprep/contract';
import { toDbDate, tx } from '@imageprep/db';
import { requireOrg, requireSession } from '@imageprep/http';
import { newId } from '@imageprep/library-api';
import type { JobsApiContext, JobsApiOptions } from '../context.js';
import { uuidFromValue } from '../options-fields.js';
import { NO_PRESET, SYSTEM_NOT_DELETABLE, SYSTEM_READ_ONLY } from '../options.js';
import { presetDefaults } from '../platform-presets.js';
import { presetJson, presetListJson, type PresetRow } from '../preset-json.js';

/** The last value of a repeated query parameter (the app's query parser keeps it). */
function queryValue(request: FastifyRequest, name: string): string | undefined {
  return (request.query as Record<string, string | undefined>)[name];
}

export async function registerPresets(
  app: FastifyInstance,
  ctx: JobsApiContext,
  _options: JobsApiOptions,
): Promise<void> {
  const { db } = ctx.deps;
  const { rules } = ctx;
  const guards = [requireSession(ctx.deps), requireOrg(ctx.deps)];
  const json = (row: PresetRow) => presetJson(row, rules);

  /** A system preset or the organization's own; a 404 otherwise. */
  const findPreset = async (request: FastifyRequest, raw: string): Promise<PresetRow> => {
    const id = uuidFromValue(raw);
    if (id === null) throw new HttpError(404, null, 'Not found.');
    const row = await db
      .selectFrom('processing_processingpreset')
      .selectAll()
      .where('id', '=', id)
      .where((eb) => eb.or([eb('is_system', '=', 1), eb('organization_id', '=', request.org!.id)]))
      .executeTakeFirst();
    if (!row) throw new HttpError(404, null, NO_PRESET);
    return row;
  };

  const reload = (id: string) =>
    db
      .selectFrom('processing_processingpreset')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow();

  app.get('/api/v1/presets/', { preHandler: guards }, async (request) => {
    const category = queryValue(request, 'category') ?? '';
    let query = db
      .selectFrom('processing_processingpreset')
      .selectAll()
      .where((eb) => eb.or([eb('is_system', '=', 1), eb('organization_id', '=', request.org!.id)]));
    if (category !== 'all') query = query.where('category', '=', category);
    const rows = await query.orderBy('is_system', 'desc').orderBy('name').execute();
    return rows.map((row) => presetListJson(row, rules));
  });

  app.post('/api/v1/presets/', { preHandler: guards }, async (request, reply) => {
    const data = await rules.validatePreset(request.body);
    const at = toDbDate(ctx.deps.clock.now());
    const id = newId();
    await db
      .insertInto('processing_processingpreset')
      .values({
        ...presetDefaults(at),
        ...rules.columns(data),
        id,
        is_system: 0,
        organization_id: request.org!.id,
      } as never)
      .execute();
    reply.code(201);
    return json(await reload(id));
  });

  app.get<{ Params: { id: string } }>(
    '/api/v1/presets/:id/',
    { preHandler: guards },
    async (request) => json(await findPreset(request, request.params.id)),
  );

  const update =
    (partial: boolean) => async (request: FastifyRequest<{ Params: { id: string } }>) => {
      const instance = await findPreset(request, request.params.id);
      if (instance.is_system) throw new HttpError(403, null, SYSTEM_READ_ONLY);
      const data = await rules.validatePreset(request.body, { instance, partial });
      await db
        .updateTable('processing_processingpreset')
        .set({ ...rules.columns(data), updated_at: toDbDate(ctx.deps.clock.now()) } as never)
        .where('id', '=', instance.id)
        .execute();
      return json(await reload(instance.id));
    };
  app.put<{ Params: { id: string } }>(
    '/api/v1/presets/:id/',
    { preHandler: guards },
    update(false),
  );
  app.patch<{ Params: { id: string } }>(
    '/api/v1/presets/:id/',
    { preHandler: guards },
    update(true),
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/presets/:id/',
    { preHandler: guards },
    async (request, reply) => {
      const instance = await findPreset(request, request.params.id);
      if (instance.is_system) throw new HttpError(403, null, SYSTEM_NOT_DELETABLE);
      await tx(db, async (trx) => {
        // `ProcessingJob.preset` is SET_NULL: a job keeps its frozen snapshot
        await trx
          .updateTable('processing_processingjob')
          .set({ preset_id: null })
          .where('preset_id', '=', instance.id)
          .execute();
        await trx.deleteFrom('processing_processingpreset').where('id', '=', instance.id).execute();
      });
      return reply.code(204).send();
    },
  );
}
