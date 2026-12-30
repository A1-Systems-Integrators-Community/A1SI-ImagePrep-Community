// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// GET /platform-presets/ (a session only: the list is the same for every
// organization). Each entry with `preset_id`, the system preset seeded from it (null until the seed has run).
import type { FastifyInstance } from 'fastify';
import { requireSession } from '@imageprep/http';
import { uuidOut } from '@imageprep/library-api';
import type { JobsApiContext } from '../context.js';
import { PLATFORM_PRESETS } from '../platform-presets.js';

export function registerPlatformPresets(app: FastifyInstance, ctx: JobsApiContext): void {
  const { db } = ctx.deps;
  app.get('/api/v1/platform-presets/', { preHandler: [requireSession(ctx.deps)] }, async () => {
    const rows = await db
      .selectFrom('processing_processingpreset')
      .select(['name', 'id'])
      .where('is_system', '=', 1)
      .where('organization_id', 'is', null)
      .where('category', '!=', '')
      .execute();
    // `dict(values_list(...))`: a repeated name keeps the last row's id
    const ids = new Map(rows.map((r) => [r.name, r.id]));
    return PLATFORM_PRESETS.map((entry) => {
      const id = ids.get(entry.name);
      return { ...entry, preset_id: id === undefined ? null : uuidOut(id) };
    });
  });
}
