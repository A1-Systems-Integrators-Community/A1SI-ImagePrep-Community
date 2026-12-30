// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Errors: `{detail, code}` bodies with their statuses, and a field-error shape for a body that fails
// validation. Nothing here puts a request value, a path or an exception message into a response or a log.
import type { ZodError, ZodIssue } from 'zod';
import { HttpError } from '@imageprep/contract';

/** The body of a request whose Content-Type no route parser takes: refused (415) only when a route reads it. */
export class UnparsedBody {
  constructor(readonly contentType: string) {}
}

/** A request's body as a route reads it: nothing sent is an empty object, and what no parser takes is a 415. */
export function jsonBody(body: unknown): unknown {
  if (body instanceof UnparsedBody)
    throw new HttpError(415, null, `Unsupported media type "${body.contentType}" in request.`);
  return body === undefined ? {} : body;
}

/** A 400 whose body is a field-error object, not `{detail}`. */
export class FieldErrors extends Error {
  readonly status = 400;
  constructor(readonly body: Record<string, unknown>) {
    super('validation failed');
    this.name = 'FieldErrors';
  }
}

const fieldTypeName = (value: unknown): string => {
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
};

const at = (value: unknown, path: readonly PropertyKey[]): unknown =>
  path.reduce<unknown>(
    (v, key) => (v && typeof v === 'object' ? (v as Record<PropertyKey, unknown>)[key] : undefined),
    value,
  );

function message(issue: ZodIssue, input: unknown): string {
  const sent = at(input, issue.path);
  if (issue.code === 'custom') return issue.message;
  if (issue.code === 'invalid_type') {
    if (sent === undefined) return 'This field is required.';
    if (sent === null) return 'This field may not be null.';
    switch (issue.expected) {
      case 'boolean':
        return 'Must be a valid boolean.';
      case 'string':
        return 'Not a valid string.';
      case 'int':
      case 'number':
        // Every numeric field of the account's schemas is an integer; a module with a float field maps its own.
        return 'A valid integer is required.';
      case 'array':
        return 'Expected a list of items but got type "' + fieldTypeName(sent) + '".';
      default:
        return 'Invalid data.';
    }
  }
  if (issue.code === 'too_small') {
    const min = Number(issue.minimum);
    if (issue.origin === 'string') {
      return min === 1
        ? 'This field may not be blank.'
        : `Ensure this field has at least ${min} characters.`;
    }
    return `Ensure this value is greater than or equal to ${min}.`;
  }
  if (issue.code === 'too_big') {
    const max = Number(issue.maximum);
    return issue.origin === 'string'
      ? `Ensure this field has no more than ${max} characters.`
      : `Ensure this value is less than or equal to ${max}.`;
  }
  if (issue.code === 'invalid_value') return `"${String(sent)}" is not a valid choice.`;
  return 'Invalid value.';
}

/** The body for a request that fails validation: `{field: [message]}`, or `non_field_errors` for a non-object body. */
export function fieldErrors(error: ZodError, input: unknown): FieldErrors {
  if (input === null) return new FieldErrors({ non_field_errors: ['This field may not be null.'] });
  if (typeof input !== 'object' || Array.isArray(input)) {
    return new FieldErrors({
      non_field_errors: [`Invalid data. Expected a dictionary, but got ${fieldTypeName(input)}.`],
    });
  }
  const body: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const field = String(issue.path[0] ?? 'non_field_errors');
    (body[field] ??= []).push(message(issue, input));
  }
  return new FieldErrors(body);
}

export const notFound = (detail = 'Not found.') => new HttpError(404, null, detail);
export const notAuthenticated = () =>
  new HttpError(
    401,
    null,
    'Authentication credentials were not provided.',
    {},
    { 'WWW-Authenticate': 'Bearer' },
  );
export const permissionDenied = (detail = 'You do not have permission to perform this action.') =>
  new HttpError(403, null, detail);
export const methodNotAllowed = (method: string, allow: string[]) =>
  new HttpError(405, null, `Method "${method}" not allowed.`, {}, { Allow: allow.join(', ') });
export const serverError = () => new HttpError(500, null, 'A server error occurred.');
