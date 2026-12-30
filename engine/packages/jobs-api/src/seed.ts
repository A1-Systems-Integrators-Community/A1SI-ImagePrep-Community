// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The system presets: the option sets below and the platform size
// presets (`platform-presets.ts`). Safe to run again: an option set that exists is left as it is, and the platform
// presets are updated by name. One transaction: any failure keeps nothing and is thrown.
import { randomUUID } from 'node:crypto';
import { toDbDate, tx, type Db } from '@imageprep/db';
import { PLATFORM_PRESETS, presetDefaults, seedPlatformPresets } from './platform-presets.js';

/** An option set offered to everyone, as field values (booleans as the database stores them). */
export type SystemPreset = { name: string } & Record<string, string | number>;

/** The engine's own option sets; a module may offer more (`JobsApiOptions.systemPresets`). */
export const SYSTEM_PRESETS: readonly SystemPreset[] = [
  { name: 'Web Optimized (JPEG)', output_format: 'jpeg', quality: 85, resize_mode: 'fit' },
  { name: 'Web Optimized (WebP)', output_format: 'webp', quality: 80, resize_mode: 'fit' },
  { name: 'PNG Lossless', output_format: 'png', quality: 100, resize_mode: 'fit' },
];

/** Seams for tests only: the platform part and its list. */
export const seedSeams: {
  platform: typeof seedPlatformPresets;
  entries: typeof PLATFORM_PRESETS;
} = { platform: seedPlatformPresets, entries: PLATFORM_PRESETS };

/** Seeds, in one transaction: the option-set presets (created when no preset without an organization has the name) and
 *  the platform size presets (created or updated by name, the ones no longer listed deleted).
 *  `more` are the option sets the modules offer. One that nothing offers any more is deleted, as an unlisted platform preset is (a job's `preset` is set to null, its
 *  options are frozen). */
export async function seedPresets(
  db: Db,
  now: Date,
  more: readonly SystemPreset[] = [],
): Promise<{
  created: number;
  removed: number;
  platform: { created: number; updated: number; deleted: number };
}> {
  const at = toDbDate(now);
  const offered = [...more, ...SYSTEM_PRESETS];
  return tx(db, async (trx) => {
    let created = 0;
    const gone = trx
      .selectFrom('processing_processingpreset')
      .select('id')
      .where('is_system', '=', 1)
      .where('organization_id', 'is', null)
      .where('category', '=', '')
      .where(
        'name',
        'not in',
        offered.map((preset) => preset.name),
      );
    await trx
      .updateTable('processing_processingjob')
      .set({ preset_id: null })
      .where('preset_id', 'in', gone)
      .execute();
    const deleted = await trx
      .deleteFrom('processing_processingpreset')
      .where('id', 'in', gone)
      .executeTakeFirst();
    const removed = Number(deleted.numDeletedRows);
    for (const preset of offered) {
      const found = await trx
        .selectFrom('processing_processingpreset')
        .select('id')
        .where('name', '=', preset.name)
        .where('organization_id', 'is', null)
        .executeTakeFirst();
      if (found) continue;
      await trx
        .insertInto('processing_processingpreset')
        .values({
          ...presetDefaults(at),
          ...preset,
          id: randomUUID().replaceAll('-', ''),
          is_system: 1,
          organization_id: null,
        })
        .execute();
      created += 1;
    }
    const platform = await seedSeams.platform(trx, at, seedSeams.entries);
    return { created, removed, platform };
  });
}
