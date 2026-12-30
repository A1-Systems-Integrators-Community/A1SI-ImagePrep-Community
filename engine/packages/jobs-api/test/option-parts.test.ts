// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Options a module adds, with the made-up ones of `stamp.ts`, at every place an option is read, kept or shown: a preset made,
// changed, listed, exported and imported, a job's own options, a job made from a preset, and the module's refusal.
import { afterEach, describe, expect, it } from 'vitest';
import {
  createOptionRules,
  createPresetPort,
  OPTION_FIELDS,
  seedPresets,
  type OptionValues,
} from '../src/index.js';
import { presetDefaults } from '../src/platform-presets.js';
import type { PresetRow } from '../src/preset-json.js';
import { dashed, dbTime, hex, insertImage, makeJobsApp, type TestApi } from './helpers.js';
import { stamps, type Checked } from './stamp.js';

type Body = Record<string, unknown>;

const PRESETS = '/api/v1/presets/';
const MODULE_FIELDS = ['stamp', 'stamp_style', 'stamp_text'];

let api: TestApi;
let checked: Checked = [];
afterEach(async () => {
  checked = [];
  await api?.close();
});
const withStamps = async () => {
  api = await makeJobsApp({ options: [stamps(checked)] });
};

const send = (method: 'POST' | 'PUT' | 'PATCH' | 'GET', url: string, payload?: Body) =>
  api.json<Body>({ method, url, ...(payload ? { payload } : {}) });
const make = (options: Body = {}) => send('POST', PRESETS, { name: 'Mine', ...options });
const job = async (options: Body) =>
  send('POST', '/api/v1/jobs/', {
    image_ids: [dashed(await insertImage(api))],
    ...(options.preset_id ? {} : { output_format: 'jpeg', quality: 80 }),
    ...options,
  });
const jobs = () =>
  api.db.selectFrom('processing_processingjob').select('options_snapshot').execute();

/** A preset's row; the module's columns are not in the engine's types. */
const rowOf = async (id: unknown) =>
  (await api.db
    .selectFrom('processing_processingpreset')
    .selectAll()
    .where('id', '=', String(id).replaceAll('-', ''))
    .executeTakeFirstOrThrow()) as unknown as Body;
async function insertPreset(fields: Body): Promise<string> {
  const id = hex();
  const row = { ...presetDefaults(dbTime()), is_system: 0, organization_id: 1, name: 'Old' };
  await api.db
    .insertInto('processing_processingpreset')
    .values({ ...row, ...fields, id } as never)
    .execute();
  return dashed(id);
}

describe('the rules of a build', () => {
  it('have the engine’s options first, then the modules’ in their order', () => {
    const none = createOptionRules();
    expect(none.names).toEqual(OPTION_FIELDS);
    expect(none.listed).toEqual([]);
    const rules = createOptionRules([stamps()]);
    expect(rules.names).toEqual([...OPTION_FIELDS, ...MODULE_FIELDS]);
    expect(rules.listed).toEqual(['stamp']);
    expect(rules.presetFields.slice(-3).map((f) => f.name)).toEqual(MODULE_FIELDS);
    expect(rules.jobFields.slice(-3).map((f) => f.name)).toEqual(MODULE_FIELDS);
  });

  it('refuse a name taken twice: by two modules, or by a module and the engine', () => {
    expect(() => createOptionRules([stamps(), stamps()])).toThrow('an option is named twice');
    const [field] = stamps().fields;
    expect(() => createOptionRules([{ fields: [{ ...field!, name: 'quality' }] }])).toThrow(
      'an option is named twice',
    );
  });

  it('give each job a default of its own: changing one snapshot changes no other', () => {
    const rules = createOptionRules([stamps()]);
    const first = rules.snapshotFromInline({ stamp: true });
    expect(first).toMatchObject({ stamp: true, stamp_style: {}, stamp_text: '' });
    (first.stamp_style as Body).ink = 'red';
    expect(rules.snapshotFromInline({}).stamp_style).toEqual({});
  });

  it('read a column that holds no JSON as the empty value', () => {
    const rules = createOptionRules([stamps()]);
    const row = (text: string) => ({ stamp_style: text, stamp: 1 }) as unknown as PresetRow;
    expect(rules.value(row('{"ink": "red"}'), 'stamp_style')).toEqual({ ink: 'red' });
    expect(rules.value(row('{oops'), 'stamp_style')).toEqual({});
    expect(rules.value(row('{}'), 'stamp')).toBe(true);
    expect(rules.columns({ stamp: false, stamp_style: { ink: 'red' }, stamp_text: 'x' })).toEqual({
      stamp: 0,
      stamp_style: '{"ink":"red"}',
      stamp_text: 'x',
    });
  });
});

describe('a preset with a module’s options', () => {
  it('keeps them, cleaned, and shows them after the engine’s own', async () => {
    await withStamps();
    const made = await make({ stamp: 'yes', stamp_style: { ink: 'RED' }, stamp_text: ' Draft ' });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({
      stamp: true,
      stamp_style: { ink: 'red' },
      stamp_text: 'Draft',
    });
    expect(Object.keys(made.body)).toEqual([
      'id',
      'organization',
      'name',
      'is_system',
      'category',
      'platform',
      ...OPTION_FIELDS,
      ...MODULE_FIELDS,
      'created_at',
      'updated_at',
    ]);
    expect((await send('GET', `${PRESETS}${made.body.id}/`)).body).toEqual(made.body);
    expect(await rowOf(made.body.id)).toMatchObject({
      stamp: 1,
      stamp_style: '{"ink":"red"}',
      stamp_text: 'Draft',
    });
    // one that says nothing of them has the columns' defaults
    expect((await make()).body).toMatchObject({ stamp: false, stamp_style: {}, stamp_text: '' });
  });

  it('refuses a bad value as a field error, beside the engine’s, and stores nothing', async () => {
    await withStamps();
    const before = (await send('GET', PRESETS)).body;
    const bad = await make({
      quality: 0,
      stamp: 'maybe',
      stamp_style: { size: 3 },
      stamp_text: 'x'.repeat(21),
    });
    expect(bad).toEqual({
      status: 400,
      body: {
        quality: ['Quality must be between 1 and 100.'],
        stamp: ['Must be a valid boolean.'],
        stamp_style: ['stamp_style knows ink only.'],
        stamp_text: ['Ensure this field has no more than 20 characters.'],
      },
    });
    expect((await make({ stamp: null })).body).toEqual({ stamp: ['This field may not be null.'] });
    expect((await send('GET', PRESETS)).body).toEqual(before);
  });

  it('PATCH changes what it names and PUT leaves what it does not', async () => {
    await withStamps();
    const { id } = (await make({ stamp: true, stamp_style: { ink: 'red' } })).body;
    const patched = await send('PATCH', `${PRESETS}${id}/`, { stamp_style: { ink: 'BLUE' } });
    expect(patched.body).toMatchObject({ stamp: true, stamp_style: { ink: 'blue' } });
    const put = await send('PUT', `${PRESETS}${id}/`, { name: 'Again', stamp: false });
    expect(put.body).toMatchObject({ name: 'Again', stamp: false, stamp_style: { ink: 'blue' } });
    expect(
      (await send('PATCH', `${PRESETS}${id}/`, { stamp_style: { ink: '' } })).body.stamp_style,
    ).toEqual({});
  });

  it('is listed with the fields the module says, no others', async () => {
    await withStamps();
    const { id } = (await make({ stamp: true, stamp_text: 'x' })).body;
    const list = (await send('GET', PRESETS)).body as unknown as Body[];
    const mine = list.find((preset) => preset.id === id)!;
    expect(mine.stamp).toBe(true);
    expect(mine).not.toHaveProperty('stamp_text');
    expect(Object.keys(mine).slice(-2)).toEqual(['stamp', 'created_at']);
    expect(list.filter((preset) => preset !== mine).every((p) => p.stamp === false)).toBe(true);
  });

  it('may be one of the option sets offered to everyone', async () => {
    await withStamps();
    const offered = [{ name: 'Stamped', stamp: 1, stamp_style: '{"ink":"red"}', quality: 70 }];
    await seedPresets(api.db, new Date(), offered);
    const list = (await send('GET', PRESETS)).body as unknown as Body[];
    const { id } = list.find((preset) => preset.name === 'Stamped')!;
    expect((await send('GET', `${PRESETS}${id}/`)).body).toMatchObject({
      is_system: true,
      quality: 70,
      stamp: true,
      stamp_style: { ink: 'red' },
      stamp_text: '',
    });
  });
});

describe('a job with a module’s options', () => {
  it('freezes them after the engine’s own, cleaned, and the defaults of those it leaves out', async () => {
    await withStamps();
    const made = await job({ stamp: true, stamp_style: { ink: 'RED' } });
    expect(made.status).toBe(201);
    const snapshot = made.body.options_snapshot as Body;
    expect(Object.keys(snapshot)).toEqual([
      'preset_id',
      'preset_name',
      ...OPTION_FIELDS,
      ...MODULE_FIELDS,
      'image_ids',
    ]);
    expect(snapshot).toMatchObject({ stamp: true, stamp_style: { ink: 'red' }, stamp_text: '' });
    const [row] = await jobs();
    expect(JSON.parse(row!.options_snapshot as string)).toEqual(snapshot);
    expect((await job({ stamp_style: [] })).body).toEqual({
      stamp_style: ['stamp_style must be an object.'],
    });
  });

  it('made from a preset has the preset’s, whatever stands beside it, and keeps them when it changes', async () => {
    await withStamps();
    const { id } = (await make({ stamp: true, stamp_text: 'then' })).body;
    const made = await job({ preset_id: id, stamp: false, stamp_text: 'beside' });
    expect(made.body.options_snapshot).toMatchObject({ stamp: true, stamp_text: 'then' });
    await send('PATCH', `${PRESETS}${id}/`, { stamp: false, stamp_text: 'now' });
    const again = await send('GET', `/api/v1/jobs/${made.body.id}/`);
    expect(again.body.options_snapshot).toMatchObject({ stamp: true, stamp_text: 'then' });
  });
});

describe('a value a module refuses', () => {
  const GOLD = { stamp_style: { ink: 'gold' } };
  const refusal = {
    status: 409,
    body: { detail: 'There is no gold ink.', code: 'stamp_refused', ink: 'gold' },
  };
  const values = (row: Body) => expect.objectContaining(row);

  it('is answered in the module’s words, and nothing is stored', async () => {
    await withStamps();
    expect(await make(GOLD)).toEqual(refusal);
    expect(await job(GOLD)).toEqual(refusal);
    expect(await jobs()).toEqual([]);
    const own = await api.db
      .selectFrom('processing_processingpreset')
      .select('id')
      .where('is_system', '=', 0)
      .execute();
    expect(own).toEqual([]);
    const red = { stamp_style: { ink: 'red' } };
    expect((await make(red)).status).toBe(201);
    expect((await job(red)).status).toBe(201);
  });

  it('comes after a field’s own error, and after the engine’s checks of a pair of options', async () => {
    await withStamps();
    expect((await make({ ...GOLD, quality: 0 })).status).toBe(400);
    expect((await make({ ...GOLD, crop_mode: 'aspect_ratio' })).body).toEqual({
      crop_aspect_ratio: ["Required when crop_mode is 'aspect_ratio'."],
    });
    expect(checked).toEqual([]);
  });

  it('is looked for in what an edit gives; the values before it are there too', async () => {
    await withStamps();
    await make({ stamp: true });
    expect(checked.splice(0)).toEqual([[{ name: 'Mine', stamp: true }, undefined]]);
    const id = await insertPreset({ stamp: 1, stamp_text: 'then', quality: 90 });
    const before = values({ stamp: true, stamp_text: 'then', stamp_style: {}, quality: 90 });
    expect((await send('PATCH', `${PRESETS}${id}/`, { stamp_text: 'now' })).status).toBe(200);
    expect(checked.splice(0)).toEqual([[{ stamp_text: 'now' }, before]]);
    for (const method of ['PATCH', 'PUT'] as const)
      expect(await send(method, `${PRESETS}${id}/`, { name: 'More', ...GOLD })).toEqual(refusal);
    expect(await rowOf(id)).toMatchObject({ stamp_text: 'now', stamp_style: '{}' });
  });

  it('is the preset’s for a job made from one, whatever stands beside it', async () => {
    await withStamps();
    const gold = await insertPreset({ stamp_style: '{"ink":"gold"}' });
    const plain = await insertPreset({ name: 'Plain' });
    expect(await job({ preset_id: gold })).toEqual(refusal);
    checked.length = 0;
    expect((await job({ preset_id: plain, stamp: true, ...GOLD })).status).toBe(201);
    expect(checked).toEqual([[values({ stamp: false, stamp_style: {} }), undefined]]);
  });

  it('is looked for by every module, in their order', async () => {
    const asked: unknown[] = [];
    const part = (name: string) => ({
      fields: [],
      check: (given: OptionValues) => void asked.push([name, given.stamp]),
    });
    const rules = createOptionRules([part('first'), stamps(), part('last')]);
    await rules.validatePreset({ name: 'x', stamp: true });
    expect(asked).toEqual([
      ['first', true],
      ['last', true],
    ]);
  });
});

describe('a module’s options in the `.imageprep` file', () => {
  const portOf = (rules = createOptionRules([stamps()])) => {
    const port = createPresetPort();
    port.bind({ db: api.db, rules, clock: api.deps.clock });
    return port.port;
  };

  it('go out as the API shows them and come back as the same preset', async () => {
    await withStamps();
    const { id } = (await make({ stamp: true, stamp_style: { ink: 'red' }, stamp_text: 'x' })).body;
    const options = portOf().exportOptions(await rowOf(id));
    expect(options).toMatchObject({ stamp: true, stamp_style: { ink: 'red' }, stamp_text: 'x' });
    const back = await portOf().importOptions(1, { ...options, name: 'Back' });
    expect(back).toMatchObject({ created: true });
    expect(await rowOf((back as { id: string }).id)).toMatchObject({
      name: 'Back',
      stamp: 1,
      stamp_style: '{"ink":"red"}',
      stamp_text: 'x',
    });
  });

  it('a bad value skips the preset, and a value the module refuses does so under the module’s code', async () => {
    await withStamps();
    const port = portOf();
    expect(await port.importOptions(1, { name: 'x', stamp_style: { size: 1 } })).toEqual({
      code: 'invalid_preset',
    });
    const gold = { name: 'x', stamp_style: { ink: 'gold' } };
    expect(await port.importOptions(1, gold)).toEqual({ code: 'stamp_skipped' });
    // a module that names none
    const unnamed = createOptionRules([{ ...stamps(), importCode: undefined }]);
    expect(await portOf(unnamed).importOptions(1, gold)).toEqual({ code: 'invalid_preset' });
    expect(await port.importOptions(1, { name: 'x', stamp_text: 'y' })).toMatchObject({
      created: true,
    });
  });

  it('a preset with an unknown option is refused when that is set, and taken when it is not', async () => {
    api = await makeJobsApp();
    const port = portOf(createOptionRules());
    const options = { name: 'x', quality: 70, stamp: false, stamp_style: {}, stamp_text: '' };
    for (const on of [{ stamp: true }, { stamp_style: { ink: 'red' } }, { stamp_text: 'x' }])
      expect(await port.importOptions(1, { ...options, ...on }), JSON.stringify(on)).toEqual({
        code: 'invalid_preset',
      });
    expect(await port.importOptions(1, options)).toMatchObject({ created: true });
  });
});

describe('a field that is no option', () => {
  it('is read past, and shown nowhere', async () => {
    api = await makeJobsApp();
    const made = await make({ stamp: true, stamp_style: 'anything' });
    expect(made.status).toBe(201);
    for (const name of MODULE_FIELDS) expect(made.body).not.toHaveProperty(name);
    const inline = await job({ stamp: true });
    expect(inline.status).toBe(201);
    expect(inline.body.options_snapshot).not.toHaveProperty('stamp');
  });
});
