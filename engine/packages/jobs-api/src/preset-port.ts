// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// library-api's `PresetPort` (the `.imageprep` bundle's presets): a preset exports as its API data less its identity,
// and imports through the same validation, so a bundle can never hold a preset the API would refuse. The sidecar builds
// the port before the app exists and binds it once the database does.
import type { Clock } from '@imageprep/contract';
import { toDbDate, type Db } from '@imageprep/db';
import { FieldErrors } from '@imageprep/http';
import { newId, type PresetPort } from '@imageprep/library-api';
import { PresetRefused, truthy, type OptionRules } from './options.js';
import { presetDefaults } from './platform-presets.js';
import { presetJson, type PresetRow } from './preset-json.js';

/** The fields an export leaves out: the preset's identity, which an import gives it afresh. */
const IDENTITY = [
  'id',
  'organization',
  'is_system',
  'category',
  'platform',
  'created_at',
  'updated_at',
];

interface PortDeps {
  db: Db;
  rules: OptionRules;
  clock: Clock;
}

export interface BoundPresetPort {
  port: PresetPort;
  bind(deps: PortDeps): void;
}

export function createPresetPort(): BoundPresetPort {
  let deps: PortDeps | null = null;
  const bound = () => {
    if (!deps) throw new Error('the preset port is used before it is bound');
    return deps;
  };
  return {
    bind(value) {
      deps = value;
    },
    port: {
      exportOptions(row) {
        const options = presetJson(row as unknown as PresetRow, bound().rules);
        for (const key of IDENTITY) delete options[key];
        return options;
      },
      async importOptions(orgId, options) {
        const { db, rules, clock } = bound();
        // an unknown option that is set is not dropped without a word: the preset would do something else
        const known = new Set([...IDENTITY, 'name', ...rules.names]);
        if (Object.entries(options).some(([name, value]) => !known.has(name) && truthy(value)))
          return { code: 'invalid_preset' };
        let data: Record<string, unknown>;
        try {
          data = await rules.validatePreset(options, { imported: true });
        } catch (error) {
          if (error instanceof PresetRefused) return { code: error.code };
          if (error instanceof FieldErrors) return { code: 'invalid_preset' };
          throw error;
        }
        const name = data.name as string;
        const existing = await db
          .selectFrom('processing_processingpreset')
          .select('id')
          .where('organization_id', '=', orgId)
          .where('is_system', '=', 0)
          .where('name', '=', name)
          .executeTakeFirst();
        if (existing) return { id: existing.id, created: false };
        const id = newId();
        await db
          .insertInto('processing_processingpreset')
          .values({
            ...presetDefaults(toDbDate(clock.now())),
            ...rules.columns(data),
            id,
            is_system: 0,
            organization_id: orgId,
          } as never)
          .execute();
        return { id, created: true };
      },
    },
  };
}
