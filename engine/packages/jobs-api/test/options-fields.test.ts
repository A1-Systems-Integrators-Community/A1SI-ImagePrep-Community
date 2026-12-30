// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The field rules (`options-fields.ts`): each coercion and message.
import { describe, expect, it } from 'vitest';
import {
  bound,
  invalid,
  jsonText,
  jsonTypeName,
  uuidFromValue,
  runFields,
  type FieldKind,
  type FieldSpec,
} from '../src/options-fields.js';

/** One field's result: the value, or its errors. */
async function one(kind: FieldKind, value: unknown, extra: Partial<FieldSpec> = {}) {
  const { data, errors } = await runFields([{ name: 'f', kind, ...extra }], { f: value });
  return errors.f ?? { value: data.f };
}

describe('the option fields', () => {
  it('BooleanField: the true and false spellings, any case, 1 and 0; anything else is invalid', async () => {
    for (const v of [true, 1, 'TRUE', 'yes', 'on', 't', 'Y', '1']) {
      expect(await one({ type: 'bool' }, v)).toEqual({ value: true });
    }
    for (const v of [false, 0, 'False', 'off', 'n', '0']) {
      expect(await one({ type: 'bool' }, v)).toEqual({ value: false });
    }
    for (const v of ['maybe', 2, [], {}, '']) {
      expect(await one({ type: 'bool' }, v)).toEqual(['Must be a valid boolean.']);
    }
  });

  it('CharField: numbers become text, a bool or container is refused, whitespace is stripped, NUL and surrogates refused', async () => {
    const char: FieldKind = { type: 'char', max: 3, blank: false };
    expect(await one(char, 12)).toEqual({ value: '12' });
    expect(await one(char, true)).toEqual(['Not a valid string.']);
    expect(await one(char, [1])).toEqual(['Not a valid string.']);
    expect(await one(char, ' ab ')).toEqual({ value: 'ab' });
    expect(await one(char, '  ')).toEqual(['This field may not be blank.']);
    expect(await one({ type: 'char', blank: true }, '  ')).toEqual({ value: '' });
    expect(await one(char, 'a\0bcd')).toEqual([
      'Ensure this field has no more than 3 characters.',
      'Null characters are not allowed.',
    ]);
    expect(await one(char, 'a\ud800')).toEqual(['Surrogate characters are not allowed: U+D800.']);
  });

  it('IntegerField: whole floats and int strings, not fractions, bools or exponents; long strings refused first', async () => {
    const int: FieldKind = { type: 'int', min: bound('0'), max: bound('10') };
    expect(await one(int, '7')).toEqual({ value: 7 });
    expect(await one(int, ' 7 ')).toEqual({ value: 7 });
    expect(await one(int, '7.000')).toEqual({ value: 7 });
    expect(await one(int, 7.5)).toEqual(['A valid integer is required.']);
    expect(await one(int, true)).toEqual(['A valid integer is required.']);
    expect(await one(int, '1e2')).toEqual(['A valid integer is required.']);
    expect(await one(int, [])).toEqual(['A valid integer is required.']);
    expect(await one(int, '9'.repeat(1001))).toEqual(['String value too large.']);
    expect(await one(int, 11)).toEqual(['Ensure this value is less than or equal to 10.']);
    expect(await one(int, -1)).toEqual(['Ensure this value is greater than or equal to 0.']);
  });

  it('FloatField: numbers, a bool as 1.0, numeric strings; inf and nan refused', async () => {
    const float: FieldKind = { type: 'float', min: bound('0.5'), max: bound('5.0') };
    expect(await one(float, '2.5')).toEqual({ value: 2.5 });
    expect(await one(float, ' 1_0e-1 ')).toEqual({ value: 1 });
    expect(await one(float, '0.1')).toEqual(['Ensure this value is greater than or equal to 0.5.']);
    expect(await one(float, true)).toEqual({ value: 1 });
    expect(await one(float, '.5')).toEqual({ value: 0.5 });
    expect(await one(float, 'inf')).toEqual(['A valid number is required.']);
    expect(await one(float, 'nan')).toEqual(['A valid number is required.']);
    expect(await one(float, 'x')).toEqual(['A valid number is required.']);
    expect(await one(float, {})).toEqual(['A valid number is required.']);
    expect(await one(float, 'x'.repeat(1001))).toEqual(['String value too large.']);
    expect(await one(float, 6)).toEqual(['Ensure this value is less than or equal to 5.0.']);
  });

  it("ChoiceField: matched by the value's text, the choice's own value returned", async () => {
    const choice: FieldKind = { type: 'choice', choices: [2, 3, 4] };
    expect(await one(choice, '3')).toEqual({ value: 3 });
    expect(await one(choice, true)).toEqual(['"True" is not a valid choice.']);
    expect(await one(choice, [2])).toEqual(['"[2]" is not a valid choice.']);
  });

  it('UUIDField: hex, braces, urn, an int, a bool; anything else invalid', async () => {
    const hex = '0123456789abcdef0123456789abcdef';
    expect(uuidFromValue(`{${hex.toUpperCase()}}`)).toBe(hex);
    expect(uuidFromValue(`urn:uuid:${hex}`)).toBe(hex);
    expect(uuidFromValue(5)).toBe('5'.padStart(32, '0'));
    expect(uuidFromValue(true)).toBe('1'.padStart(32, '0'));
    expect(uuidFromValue(-1)).toBeNull();
    expect(uuidFromValue(1.5)).toBeNull();
    expect(uuidFromValue('xyz')).toBeNull();
    expect(uuidFromValue(`-${hex.slice(1)}`)).toBeNull();
    expect(await one({ type: 'uuid' }, 'nope')).toEqual(['Must be a valid UUID.']);
  });

  it('ListField of UUIDs: a mapping or a number is not a list', async () => {
    expect(await one({ type: 'uuidList' }, { a: 1 })).toEqual([
      'Expected a list of items but got type "dict".',
    ]);
    expect(await one({ type: 'uuidList' }, 4)).toEqual([
      'Expected a list of items but got type "int".',
    ]);
  });

  it('required, null, defaults, partial updates, validators and methods', async () => {
    const fields: FieldSpec[] = [
      { name: 'a', kind: { type: 'int' }, required: true },
      { name: 'b', kind: { type: 'int' }, default: () => 5 },
      { name: 'c', kind: { type: 'int' }, allowNull: true },
      { name: 'd', kind: { type: 'int' } },
      {
        name: 'e',
        kind: { type: 'json' },
        validators: [
          (v) => {
            if (v === 'bad') throw invalid('bad value');
            return 'ignored';
          },
        ],
      },
      { name: 'f', kind: { type: 'int' }, method: (v) => (v as number) * 2 },
    ];
    expect(await runFields(fields, { c: null, d: null, e: 'bad', f: 2 })).toEqual({
      data: { b: 5, c: null, f: 4 },
      errors: {
        a: ['This field is required.'],
        d: ['This field may not be null.'],
        e: ['bad value'],
      },
    });
    expect(await runFields(fields, { e: 'fine' }, true)).toEqual({
      data: { e: 'fine' },
      errors: {},
    });
  });

  it('jsonText and jsonTypeName print the message forms', () => {
    expect(jsonText(null)).toBe('None');
    expect(jsonText(false)).toBe('False');
    expect(jsonText({ r: [1, "it's"] })).toBe("{'r': [1, 'it\\'s']}");
    expect(jsonTypeName(null)).toBe('NoneType');
    expect(jsonTypeName([])).toBe('list');
    expect(jsonTypeName(1.5)).toBe('float');
    expect(jsonTypeName(true)).toBe('bool');
    expect(jsonTypeName('')).toBe('str');
  });
});
