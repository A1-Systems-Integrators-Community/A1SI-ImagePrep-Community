// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The `parse` worker kind: untrusted bytes are read only here, in a child with the `parse` profile (no addon, no child
 * process, reads only the file it was given). `parseHandler(ops)` is the handler of a parse worker entry: **only the ops
 * it lists run** (an allow-list); anything else is refused by name. The ops here read a
 * header (`probe`) and nothing more; `tasks`' upload entry adds its own (`upload-parse.ts`).
 */
import { closeSync, openSync } from 'node:fs';
import type { WorkerContext, WorkerHandler } from './child.js';
import { fdSource, probeSource, type ByteSource } from './probe.js';

export class CodedError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export type ParseOp = (payload: Record<string, unknown>, ctx: WorkerContext) => unknown;

/** Runs `fn` on a file read by offsets (never whole), and closes it. */
export function withSource<T>(file: string, fn: (source: ByteSource) => T): T {
  const fd = openSync(file, 'r');
  try {
    return fn(fdSource(fd));
  } finally {
    closeSync(fd);
  }
}

function pathOf(payload: Record<string, unknown>): string {
  if (typeof payload.path !== 'string' || payload.path.length === 0) {
    throw new CodedError('parse_not_allowed', 'a parse needs a file path');
  }
  return payload.path;
}

/** A header the probe cannot read, or a read that fails, is a refusal with one code, not a crash. */
function unreadable<T>(fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    throw new CodedError('unreadable_image', (error as Error).message.slice(0, 200));
  }
}

export const headerOps: Record<string, ParseOp> = {
  probe: (payload) => unreadable(() => withSource(pathOf(payload), probeSource)),
};

export function parseHandler(ops: Record<string, ParseOp> = headerOps): WorkerHandler {
  return (raw, ctx) => {
    const payload = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const op =
      typeof payload.op === 'string' && Object.hasOwn(ops, payload.op) ? ops[payload.op] : null;
    if (!op) throw new CodedError('parse_not_allowed', 'that parse is not allowed');
    return op(payload, ctx);
  };
}
