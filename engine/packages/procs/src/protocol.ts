// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The host to worker protocol: JSON lines over the child's fd 3 (`host.ts`). Small messages only (paths, numbers,
 * results); **bytes travel in files** in the worker's private folder, never through a pipe. A line is at most 1 MiB.
 */
export const MAX_LINE_BYTES = 1 << 20;

export type HostMessage =
  | {
      type: 'init';
      budgetMs: number;
      rssCapBytes: number;
      nonce: string;
      tree?: boolean;
      /** The kind may start threads of its own (`Profile.unlimited`); without it the worker gives the right back. */
      threads?: boolean;
    }
  | { type: 'request'; id: number; payload: unknown }
  | { type: 'cancel'; id: number };

export type WorkerMessage =
  | { type: 'ready' }
  | { type: 'progress'; id: number; value: unknown }
  | { type: 'result'; id: number; value: unknown }
  | { type: 'error'; id: number; message: string; code?: string };

export class ProtocolError extends Error {}

/** A refusal code a worker may send with an error (`too_many_pixels`, `parse_budget`): lower case and short. */
export const CODE_PATTERN = /^[a-z][a-z0-9_]{0,47}$/;
/** An error message from a worker is cut to this many characters (it ends up in a log and an error body). */
export const MAX_MESSAGE_CHARS = 500;

export function encode(message: HostMessage | WorkerMessage): string {
  const line = `${JSON.stringify(message)}\n`;
  if (Buffer.byteLength(line) > MAX_LINE_BYTES) throw new ProtocolError('message over 1 MiB');
  return line;
}

/** Splits a byte stream into lines; a line over the limit is a protocol error (the sender is killed). */
export class LineReader {
  private buffer = '';

  constructor(
    private readonly onLine: (line: string) => void,
    private readonly max = MAX_LINE_BYTES,
  ) {}

  push(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.length > this.max) throw new ProtocolError('line over 1 MiB');
      this.onLine(line);
      newline = this.buffer.indexOf('\n');
    }
    if (this.buffer.length > this.max) throw new ProtocolError('line over 1 MiB');
  }
}

/**
 * A worker's reply, checked field by field: the type from a fixed list, an integer id, and nothing else is believed. A
 * worker that sends a failure `kind` of its own (`{"type":"error","kind":"budget"}`) gets it ignored: the host decides
 * why a worker failed (`ProcError.kind`), never the worker.
 */
export function decodeWorker(line: string): WorkerMessage {
  const value = decode<WorkerMessage>(line) as unknown as Record<string, unknown>;
  const { type, id } = value;
  if (type === 'ready') return { type };
  if (!Number.isSafeInteger(id)) throw new ProtocolError('a message without an id');
  if (type === 'progress') return { type, id: id as number, value: value.value };
  if (type === 'result') return { type, id: id as number, value: value.value };
  if (type === 'error') {
    const message = typeof value.message === 'string' ? value.message : 'failed';
    const code =
      typeof value.code === 'string' && CODE_PATTERN.test(value.code) ? value.code : undefined;
    return {
      type,
      id: id as number,
      message: message.slice(0, MAX_MESSAGE_CHARS),
      ...(code ? { code } : {}),
    };
  }
  throw new ProtocolError('an unknown message type');
}

export function decode<T extends HostMessage | WorkerMessage>(line: string): T {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new ProtocolError('a line that is not JSON');
  }
  if (
    typeof value !== 'object' ||
    value === null ||
    typeof (value as { type?: unknown }).type !== 'string'
  ) {
    throw new ProtocolError('a message without a type');
  }
  return value as T;
}
