// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Small shared helpers: ids, JSON columns, dates, the context every route receives.
import { randomUUID } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { Deps } from '@imageprep/http';
import type { LibraryFiles } from '@imageprep/storage';
import { toApiDate, toDbDate } from '@imageprep/db';
import type { FileSigner } from './file-urls.js';
import type { FileKind } from './kinds.js';
import type { LibraryPart } from './parts.js';
import type { UploadProbe } from './probe.js';
import type { Limits } from './safety.js';
import type { Transfers } from './transfers.js';

export interface LibraryContext {
  deps: Deps;
  files: LibraryFiles;
  probe: UploadProbe;
  limits: Limits;
  signer: FileSigner;
  /** Directories an import by path must not read from (the data folder). */
  dataDirs: string[];
  /** Where a bundle's work files go (`<data dir>/tmp`). */
  tmpDir: string;
  /** Tasks are queued by name; a stub `jobs` (a test that composes no queue) is tolerated and logged. */
  enqueue(name: string, args: readonly unknown[]): Promise<void>;
  /** The preset rows of a bundle (the jobs API supplies the validator); absent: presets are skipped. */
  presets?: PresetPort;
  /** What the modules add. */
  parts: readonly LibraryPart[];
  /** The modules' kinds of original. */
  kinds: readonly FileKind[];
  /** The running imports and exports (`transfers.ts`). */
  transfers: Transfers;
}

export interface PresetPort {
  /** The options of a user preset row, in the form `import` takes back. */
  exportOptions(row: Record<string, unknown>): Record<string, unknown>;
  /** Validates and inserts one preset; returns its id, or a refusal code. */
  importOptions(
    orgId: number,
    options: Record<string, unknown>,
  ): Promise<{ id: string; created?: boolean } | { code: string }>;
}

const HEX = /^[0-9a-f]{32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The database form (32 hex) as the API shows it. */
export function uuidOut(hex: string): string {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** A URL path id (lower case, hyphenated) as the database form, else null. */
export function pathUuid(text: string): string | null {
  return UUID.test(text) ? text.replaceAll('-', '') : null;
}

/** A body UUID (hyphenated, bare hex, braces, `urn:uuid:`, any case) as the database form. */
export function bodyUuid(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value
    .trim()
    .toLowerCase()
    .replace(/^urn:uuid:/, '')
    .replace(/^\{(.*)\}$/, '$1');
  if (HEX.test(text)) return text;
  return UUID.test(text) ? text.replaceAll('-', '') : null;
}

export const newId = (): string => randomUUID().replaceAll('-', '');

export function parseJson<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

export const apiDate = (text: string | null): string | null =>
  text === null ? null : toApiDate(text);
export const nowDb = (ctx: LibraryContext): string => toDbDate(ctx.deps.clock.now());

/** The request's own origin, as `request.build_absolute_uri` makes it. */
export function requestOrigin(request: FastifyRequest): string {
  return `http://${request.headers.host ?? ''}`;
}

/** A browser-reachable URL for a file-proxy path, signed for the signed-in user. */
export async function fileUrl(
  ctx: LibraryContext,
  request: FastifyRequest,
  path: string,
): Promise<string> {
  const principal = request.principal;
  let target = path;
  if (principal) {
    const sig = ctx.signer.signPath(path, principal.userId, principal.generation);
    target = `${path}?sig=${encodeURIComponent(sig)}`;
  }
  return `${requestOrigin(request)}${target}`;
}

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
