// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The bundle's preset port.
import { afterEach, describe, expect, it } from 'vitest';
import { createOptionRules } from '../src/options.js';
import { createPresetPort } from '../src/preset-port.js';
import { makeJobsApp, otherOrg, type TestApi } from './helpers.js';

let api: TestApi;
afterEach(async () => {
  await api?.close();
});

const bound = (a: TestApi) => {
  const port = createPresetPort();
  port.bind({ db: a.db, rules: createOptionRules(), clock: a.deps.clock });
  return port.port;
};

describe('the preset port', () => {
  it('exports the preset data less its identity, and imports it back as an equal preset', async () => {
    api = await makeJobsApp();
    const created = await api.json({
      method: 'POST',
      url: '/api/v1/presets/',
      payload: {
        name: 'Mine',
        output_format: 'png',
        quality: 70,
        film_grain: true,
        rotation_fill_color: [1, 2, 3],
      },
    });
    const row = await api.db
      .selectFrom('processing_processingpreset')
      .selectAll()
      .where('name', '=', 'Mine')
      .executeTakeFirstOrThrow();
    const port = bound(api);
    const options = port.exportOptions(row as unknown as Record<string, unknown>);
    for (const key of [
      'id',
      'organization',
      'is_system',
      'category',
      'platform',
      'created_at',
      'updated_at',
    ]) {
      expect(options).not.toHaveProperty(key);
    }
    expect(options).toMatchObject({
      name: 'Mine',
      quality: 70,
      film_grain: true,
      rotation_fill_color: [1, 2, 3],
    });
    // the same name in the organization: the existing preset, nothing created
    expect(await port.importOptions(1, options)).toEqual({
      id: (created.body.id as string).replaceAll('-', ''),
      created: false,
    });
    // another organization gets its own
    const other = await otherOrg(api.db);
    const result = await port.importOptions(other, options);
    expect(result).toMatchObject({ created: true });
    const copy = await api.db
      .selectFrom('processing_processingpreset')
      .selectAll()
      .where('id', '=', (result as { id: string }).id)
      .executeTakeFirstOrThrow();
    expect(copy).toMatchObject({
      organization_id: other,
      is_system: 0,
      name: 'Mine',
      quality: 70,
      film_grain: 1,
      rotation_fill_color: '[1,2,3]',
    });
  });

  it('refuses what the API refuses, and an option it does not know that is switched on', async () => {
    api = await makeJobsApp();
    const port = bound(api);
    for (const options of [
      { quality: 70 },
      { name: 'x', target_width: 0 },
      { name: 'x', sparkle: true },
      { name: 'x', constructor: 'y' },
    ])
      expect(await port.importOptions(1, options), JSON.stringify(options)).toEqual({
        code: 'invalid_preset',
      });
    // switched off, it changes nothing: the preset is what it was
    expect(await port.importOptions(1, { name: 'x', sparkle: false, glitter: [] })).toMatchObject({
      created: true,
    });
  });

  it('refuses to work before it is bound', async () => {
    const { port } = createPresetPort();
    await expect(port.importOptions(1, { name: 'x' })).rejects.toThrow('before it is bound');
  });
});
