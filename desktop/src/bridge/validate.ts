// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/** What main accepts from the page for a bridge call: two plain strings and, for images, a folder id. Nothing else. */
import path from 'node:path';
import type { AddedDownload } from '../modules';

/** The names of the files the image dialog shows: the types the engine takes (`engine/packages/library-api/src/folder-scan.ts`). */
export const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'jfif', 'png', 'webp', 'avif', 'tif', 'tiff'];

export interface CallContext {
  sessionToken: string;
  organizationId: string;
}

export interface ImportImagesOptions extends CallContext {
  folderId: string | null;
}

const SESSION_TOKEN = /^[A-Za-z0-9._~+/=-]{16,512}$/;
export const ID = /^[A-Za-z0-9-]{1,64}$/;

export function plainObject(
  value: unknown,
  allowed: readonly string[],
): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const record = value as Record<string, unknown>;
  // A path, or any other key, is refused whole: the page chooses nothing a dialog should choose.
  return Object.keys(record).every((key) => allowed.includes(key)) ? record : null;
}

export function parseContext(value: unknown): CallContext | null {
  const record = plainObject(value, ['sessionToken', 'organizationId']);
  if (!record) return null;
  const { sessionToken, organizationId } = record;
  if (typeof sessionToken !== 'string' || !SESSION_TOKEN.test(sessionToken)) return null;
  if (typeof organizationId !== 'string' || !ID.test(organizationId)) return null;
  return { sessionToken, organizationId };
}

export function parseImportImages(value: unknown): ImportImagesOptions | null {
  const record = plainObject(value, ['sessionToken', 'organizationId', 'folderId']);
  if (!record) return null;
  const context = parseContext({
    sessionToken: record.sessionToken,
    organizationId: record.organizationId,
  });
  if (!context) return null;
  const { folderId } = record;
  if (folderId === undefined || folderId === null) return { ...context, folderId: null };
  if (typeof folderId !== 'string' || !ID.test(folderId)) return null;
  return { ...context, folderId };
}

export interface DownloadOptions extends CallContext {
  /** The API path, built here: the page names a thing in the library, never a URL or a path. */
  route: string;
  kind: string;
  /** The name the save dialog offers for a kind a module adds, when the engine gives none. */
  name?: string;
}

const PLATFORM = /^[a-z]{1,32}$/;
export const text = (value: unknown, pattern: RegExp): value is string =>
  typeof value === 'string' && pattern.test(value);

export function parseDownload(
  value: unknown,
  added: Readonly<Record<string, AddedDownload>> = {},
): DownloadOptions | null {
  const { kind: named } = (value ?? {}) as { kind?: unknown };
  const own = typeof named === 'string' && Object.hasOwn(added, named) ? added[named] : null;
  // Each kind takes exactly its own fields.
  const fields = own ? own.fields : named === 'platform' ? ['platform'] : [];
  const record = plainObject(value, ['sessionToken', 'organizationId', 'kind', 'id', ...fields]);
  if (!record) return null;
  const context = parseContext({
    sessionToken: record.sessionToken,
    organizationId: record.organizationId,
  });
  const { kind, id, platform } = record;
  if (!context || typeof kind !== 'string' || !text(id, ID)) return null;
  if (own) {
    if (!own.fields.every((field) => typeof record[field] === 'string')) return null;
    // Its own fields alone: the session's token is no part of a route
    const given = Object.fromEntries(own.fields.map((field) => [field, record[field] as string]));
    const route = own.route(id, given);
    return route === null ? null : { ...context, kind, route, name: own.name };
  }
  let route: string;
  switch (kind) {
    case 'image':
      route = `/api/v1/images/${id}/download/`;
      break;
    case 'variants':
      route = `/api/v1/images/${id}/download-variants/`;
      break;
    case 'batch':
      route = `/api/v1/batches/${id}/download/`;
      break;
    case 'platform':
      if (!text(platform, PLATFORM)) return null;
      route = `/api/v1/batches/${id}/download/${platform}/`;
      break;
    case 'job':
      route = `/api/v1/jobs/${id}/download/`;
      break;
    default:
      return null;
  }
  return { ...context, kind, route };
}

/** `\\host\share` in either slash: looking at such a path already talks to its server. */
export const isNetworkPath = (value: string): boolean => /^[\\/]{2}/.test(value);

/** The `\\host\share` a network path is on: what a confirmation names. */
export const shareRoot = (value: string): string =>
  /^[\\/]{2}[^\\/]*(?:[\\/][^\\/]+)?/.exec(value)?.[0] ?? value;

/** A path from a native dialog or a drop: absolute, no NUL, bounded. */
export function isDialogPath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) return false;
  if (value.includes('\0')) return false;
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\');
}

/**
 * A dropped path as this OS writes it, with no `.` or `..` part or doubled separator: padding could hide the folder's
 * name in the confirmation. (POSIX folds a leading `//`, which is kept here as a network path. Windows puts a separator
 * after a share alone, `\\nas\photos`, which Explorer drops without one.)
 */
export function isDroppedPath(
  value: unknown,
  platform: NodeJS.Platform = process.platform,
): value is string {
  if (!isDialogPath(value)) return false;
  if (platform === 'win32') {
    const normal = path.win32.normalize(value);
    return normal === value || (value.startsWith('\\\\') && normal === `${value}\\`);
  }
  const normal = path.posix.normalize(value);
  return normal === value || (value.startsWith('//') && normal === value.slice(1));
}

/**
 * Characters that must not reach the page, or a dialog, in a name: the C0 and C1 controls, the line separators, and
 * whatever Unicode says is drawn as nothing (the zero-width and direction marks, the bidi embeddings, overrides and
 * isolates, the variation selectors, the tags, the fillers). By their properties: a literal bidi control in this file would
 * fail the Trojan Source guard.
 */
const HIDDEN = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}\p{Default_Ignorable_Code_Point}\uFEFF]/gu;

export const withoutHidden = (text: string): string => text.replace(HIDDEN, '');
