// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// HttpError and its body: every refusal the engine sends is `{detail, code, ...extra}` with the status the error table
// (`errors.json`) gives. A generic refusal (not found, method not allowed, ...) carries a `detail` and no `code`.
import type { ErrorCode } from './generated/errors.js';
import { errorCodes } from './generated/errors.js';

export class HttpError extends Error {
  readonly status: number;
  /** The error table's code, or null for a plain `{detail}` refusal. */
  readonly code: string | null;
  readonly detail: string;
  readonly extra: Record<string, unknown>;
  readonly headers: Record<string, string>;

  constructor(
    status: number,
    code: string | null,
    detail: string,
    extra: Record<string, unknown> = {},
    headers: Record<string, string> = {},
  ) {
    super(code ?? detail);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.extra = extra;
    this.headers = headers;
  }

  /** The JSON body: key order is `detail`, `code`, then the extras. */
  body(): Record<string, unknown> {
    return this.code === null
      ? { detail: this.detail, ...this.extra }
      : { detail: this.detail, code: this.code, ...this.extra };
  }
}

/** A refusal with a code from the error table; the status must be one the table lists for it. */
export function refusal(
  status: number,
  code: ErrorCode,
  detail: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): HttpError {
  const listed: readonly number[] = errorCodes[code].statuses;
  if (!listed.includes(status)) {
    throw new Error(`error code ${code} is not sent with status ${status}`);
  }
  return new HttpError(status, code, detail, extra, headers);
}
