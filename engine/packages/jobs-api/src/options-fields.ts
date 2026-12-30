// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The field rules of the processing options: a field validates in declaration order, every field's errors are collected,
// and the cross-field check runs only when every field passed. The coercions and messages below are part of the API: the
// recorded traces (`engine/conformance/`) hold them.
import { trimSpace } from '@imageprep/contract';
import { parseWholeNumber } from '@imageprep/pixels';

/** A failure inside a validator or a field's own check, with its message. */
export class Invalid extends Error {
  constructor(readonly messages: string[] | Record<string, unknown>) {
    super('invalid');
  }
}
export const invalid = (message: string): Invalid => new Invalid([message]);

/** A numeric bound and the text the message prints for it (`5.0` and `5` are different messages). */
export interface Bound {
  value: number;
  text: string;
}
export const bound = (text: string): Bound => ({ value: Number(text), text });

export type FieldKind =
  | { type: 'bool' }
  | { type: 'char'; max?: number; blank?: boolean }
  | { type: 'int'; min?: Bound; max?: Bound }
  | { type: 'float'; min?: Bound; max?: Bound }
  | { type: 'choice'; choices: readonly (string | number)[] }
  | { type: 'json' }
  | { type: 'uuid' }
  | { type: 'uuidList' };

export interface FieldSpec {
  name: string;
  kind: FieldKind;
  required?: boolean;
  allowNull?: boolean;
  /** A field with a default puts it in the validated data when the input leaves it out (not on a partial update). */
  default?: () => unknown;
  /** Field-level validators: run on a given value; what they return is ignored. */
  validators?: ((value: unknown) => unknown)[];
  /** The field's own check: runs on the field's value, whatever its source, and replaces it. */
  method?: (value: unknown) => unknown | Promise<unknown>;
}

const MAX_STRING_LENGTH = 1000;
/** A number in a string: a sign, underscores between digits, an exponent; inf and nan. */
const FLOAT_TEXT =
  /^[+-]?(?:(?:\d(?:_?\d)*)?\.\d(?:_?\d)*|\d(?:_?\d)*\.?)(?:[eE][+-]?\d(?:_?\d)*)?$/;
const FLOAT_SPECIAL_TEXT = /^[+-]?(?:inf|infinity|nan)$/i;

/** The text of a JSON value in messages and string coercions (`None`, `True`, `False`, quoted strings in lists). */
export function jsonText(value: unknown): string {
  if (value === null) return 'None';
  if (value === true) return 'True';
  if (value === false) return 'False';
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  return quotedRepr(value);
}

function quotedRepr(value: unknown): string {
  if (typeof value === 'string')
    return `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
  if (Array.isArray(value)) return `[${value.map(quotedRepr).join(', ')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .map(([k, v]) => `${quotedRepr(k)}: ${quotedRepr(v)}`)
      .join(', ')}}`;
  }
  return jsonText(value);
}

/** The type name of a JSON value in messages (`str`, `int`, `NoneType`, ...). */
export function jsonTypeName(value: unknown): string {
  if (value === null) return 'NoneType';
  if (Array.isArray(value)) return 'list';
  switch (typeof value) {
    case 'string':
      return 'str';
    case 'number':
      return Number.isInteger(value) ? 'int' : 'float';
    case 'boolean':
      return 'bool';
    default:
      return 'dict';
  }
}

const HEX_INT_TEXT = /^([+-]?)(?:0[xX])?_?([0-9a-fA-F]+(?:_[0-9a-fA-F]+)*)$/;

/** A UUID from a string or an integer (a bool is one); the 32-hex form, or null. */
export function uuidFromValue(value: unknown): string | null {
  let n: bigint;
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isInteger(value))) {
    n = BigInt(Number(value));
  } else if (typeof value === 'string') {
    let text = value.replaceAll('urn:', '').replaceAll('uuid:', '');
    text = text
      .replace(/^[{}]+/, '')
      .replace(/[{}]+$/, '')
      .replaceAll('-', '');
    if ([...text].length !== 32) return null;
    const m = HEX_INT_TEXT.exec(trimSpace(text));
    if (!m) return null;
    n = BigInt(`0x${m[2]!.replaceAll('_', '')}`);
    if (m[1] === '-') n = -n;
  } else {
    return null;
  }
  if (n < 0n || n >= 1n << 128n) return null;
  return n.toString(16).padStart(32, '0');
}

function rangeErrors(value: number, kind: { min?: Bound; max?: Bound }): string[] {
  // The max message comes first, then the min; every failing bound keeps its message.
  const errors: string[] = [];
  if (kind.max && value > kind.max.value) {
    errors.push(`Ensure this value is less than or equal to ${kind.max.text}.`);
  }
  if (kind.min && value < kind.min.value) {
    errors.push(`Ensure this value is greater than or equal to ${kind.min.text}.`);
  }
  return errors;
}

/** Type conversion and the field's own validators. Throws `Invalid`. */
function convert(kind: FieldKind, data: unknown): unknown {
  switch (kind.type) {
    case 'bool': {
      const lower = typeof data === 'string' ? data.toLowerCase() : data;
      if (
        lower === true ||
        lower === 1 ||
        ['t', 'y', 'yes', 'true', 'on', '1'].includes(lower as string)
      ) {
        return true;
      }
      if (
        lower === false ||
        lower === 0 ||
        ['f', 'n', 'no', 'false', 'off', '0'].includes(lower as string)
      ) {
        return false;
      }
      throw invalid('Must be a valid boolean.');
    }
    case 'char': {
      if (typeof data !== 'string' && typeof data !== 'number')
        throw invalid('Not a valid string.');
      const value = trimSpace(String(data));
      const errors: string[] = [];
      if (kind.max !== undefined && [...value].length > kind.max) {
        errors.push(`Ensure this field has no more than ${kind.max} characters.`);
      }
      if (value.includes('\0')) errors.push('Null characters are not allowed.');
      for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdfff) {
          errors.push(
            `Surrogate characters are not allowed: U+${code.toString(16).toUpperCase()}.`,
          );
          break;
        }
      }
      if (errors.length) throw new Invalid(errors);
      return value;
    }
    case 'int': {
      if (typeof data === 'string' && data.length > MAX_STRING_LENGTH) {
        throw invalid('String value too large.');
      }
      const text =
        typeof data === 'string' || typeof data === 'number'
          ? String(data).replace(/\.0*\s*$/, '')
          : null;
      const value = text === null || text.includes('e') ? null : parseWholeNumber(text);
      if (value === null || !Number.isFinite(value)) throw invalid('A valid integer is required.');
      const errors = rangeErrors(value, kind);
      if (errors.length) throw new Invalid(errors);
      return value;
    }
    case 'float': {
      if (typeof data === 'string' && data.length > MAX_STRING_LENGTH) {
        throw invalid('String value too large.');
      }
      let value: number;
      if (typeof data === 'number') value = data;
      else if (typeof data === 'boolean') value = data ? 1 : 0;
      else if (typeof data === 'string') {
        const text = trimSpace(data);
        if (FLOAT_SPECIAL_TEXT.test(text)) throw invalid('A valid number is required.');
        if (!FLOAT_TEXT.test(text)) throw invalid('A valid number is required.');
        value = Number(text.replaceAll('_', ''));
      } else throw invalid('A valid number is required.');
      if (!Number.isFinite(value)) throw invalid('A valid number is required.');
      const errors = rangeErrors(value, kind);
      if (errors.length) throw new Invalid(errors);
      return value;
    }
    case 'choice': {
      const key = jsonText(data);
      const found = kind.choices.find((c) => String(c) === key);
      if (found === undefined) throw invalid(`"${key}" is not a valid choice.`);
      return found;
    }
    case 'json':
      return data;
    case 'uuid': {
      const id = uuidFromValue(data);
      if (id === null) throw invalid('Must be a valid UUID.');
      return id;
    }
    case 'uuidList': {
      if (typeof data === 'string' || !Array.isArray(data)) {
        throw invalid(`Expected a list of items but got type "${jsonTypeName(data)}".`);
      }
      const errors: Record<string, string[]> = {};
      const ids: string[] = [];
      data.forEach((item, index) => {
        if (item === null) errors[String(index)] = ['This field may not be null.'];
        else {
          const id = uuidFromValue(item);
          if (id === null) errors[String(index)] = ['Must be a valid UUID.'];
          else ids.push(id);
        }
      });
      if (Object.keys(errors).length) throw new Invalid(errors);
      return ids;
    }
  }
}

/** A character field's blank check: empty, or only whitespace. */
function blankText(data: unknown): boolean {
  return data === '' || trimSpace(jsonText(data)) === '';
}

export interface ValidateResult {
  data: Record<string, unknown>;
  errors: Record<string, unknown>;
}

/**
 * Each field in order; a field the input leaves out is skipped on a partial update,
 * refused when required, else takes its default (or stays out). Returns the validated values and the errors.
 */
export async function runFields(
  fields: readonly FieldSpec[],
  input: Record<string, unknown>,
  partial = false,
): Promise<ValidateResult> {
  const data: Record<string, unknown> = {};
  const errors: Record<string, unknown> = {};
  for (const field of fields) {
    try {
      let value: unknown;
      if (!Object.hasOwn(input, field.name)) {
        if (partial) continue;
        if (field.required) throw invalid('This field is required.');
        if (!field.default) continue;
        value = field.default();
      } else {
        const sent = input[field.name];
        if (sent === null) {
          if (!field.allowNull) throw invalid('This field may not be null.');
          value = null;
        } else if (field.kind.type === 'char' && blankText(sent)) {
          if (!field.kind.blank) throw invalid('This field may not be blank.');
          value = '';
        } else {
          value = convert(field.kind, sent);
          const messages: unknown[] = [];
          for (const validator of field.validators ?? []) {
            try {
              validator(value);
            } catch (error) {
              if (!(error instanceof Invalid)) throw error;
              messages.push(...(Array.isArray(error.messages) ? error.messages : [error.messages]));
            }
          }
          if (messages.length) throw new Invalid(messages as string[]);
        }
      }
      data[field.name] = field.method ? await field.method(value) : value;
    } catch (error) {
      if (!(error instanceof Invalid)) throw error;
      errors[field.name] = error.messages;
    }
  }
  return { data, errors };
}
