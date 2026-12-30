// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The routes that read or write paths on the user's disk: import by path or a whole folder, library export
// and import. Each takes a `transfer` naming the operation, tells `ctx.transfers` how far it has got, and stops between
// files when asked to (`routes/transfers.ts`).
// Main process only (`requireMain()` is the first guard: the renderer is a web page and holds the launch token alone, so
// it gets a 403 whatever else is wrong with its request); the shell's file dialogs run in main, which calls these.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { FieldErrors, requireMain, requireOrg, requireSession } from '@imageprep/http';
import { HttpError } from '@imageprep/contract';
import { BundleError, exportLibrary, importLibrary } from '../bundle.js';
import { importFolder } from '../folder-import.js';
import { ScanError, type ScanCode } from '../folder-scan.js';
import { bodyUuid, isRecord, uuidOut, type LibraryContext } from '../format.js';
import { folderGone, importPath } from '../import-paths.js';
import { bodyOf } from './tags-folders.js';

/** The files of one path import, in one request, so that all of it runs on the session it was checked with. */
export const MAX_PATHS = 10_000;
/** The body of a path import: `MAX_PATHS` paths of 1,600 bytes each, far past what a JSON body may otherwise be. */
export const MAX_IMPORT_BODY = 16 * 1024 * 1024;
const BUNDLE_STATUS: Record<string, number> = {
  busy: 409,
  exists: 409,
  cancelled: 409,
  schema_too_new: 409,
  insufficient_space: 507,
  not_found: 404,
};

const SCAN_STATUS: Partial<Record<ScanCode, number>> = { not_found: 404 };

const lengthError = (n: number) => `Ensure this field has no more than ${n} characters.`;

/** One path in a body: the text as given (a file or folder name may end in a space), or the field's errors. */
function pathField(raw: unknown): { text: string } | { errors: string[] } {
  if (raw === undefined) return { errors: ['This field is required.'] };
  if (raw === null) return { errors: ['This field may not be null.'] };
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    return { errors: ['Not a valid string.'] };
  }
  const text = String(raw);
  if (text.trim() === '') return { errors: ['This field may not be blank.'] };
  if (text.length > 4096) return { errors: [lengthError(4096)] };
  return { text };
}

/** `folder_id` and `tag_ids` of an import's body, into `errors` when they are not what they should be. */
function targetFields(
  body: Record<string, unknown>,
  errors: Record<string, unknown>,
): { folderId: string | null; tagIds: number[] } {
  let folderId: string | null = null;
  if (body.folder_id !== undefined && body.folder_id !== null) {
    folderId = bodyUuid(body.folder_id);
    if (folderId === null) errors.folder_id = ['Must be a valid UUID.'];
  }
  const tagIds: number[] = [];
  if (body.tag_ids !== undefined) {
    if (!Array.isArray(body.tag_ids))
      errors.tag_ids = ['Expected a list of items but got type "str".'];
    else if (body.tag_ids.length > 100)
      errors.tag_ids = ['Ensure this field has no more than 100 elements.'];
    else {
      const child: Record<string, string[]> = {};
      body.tag_ids.forEach((value, i) => {
        if (typeof value === 'number' && Number.isInteger(value)) tagIds.push(value);
        else if (typeof value === 'string' && /^\s*[+-]?\d+\s*$/.test(value))
          tagIds.push(Number(value));
        else child[String(i)] = ['A valid integer is required.'];
      });
      if (Object.keys(child).length) errors.tag_ids = child;
    }
  }
  return { folderId, tagIds };
}

/** `transfer` of an import or export: the id the caller gives the operation, or undefined when not given. */
function transferField(body: Record<string, unknown>, errors: Record<string, unknown>) {
  if (body.transfer === undefined) return undefined;
  const hex = isRecord(body.transfer) ? bodyUuid(body.transfer.id) : null;
  if (hex === null) {
    errors.transfer = ['Not a valid operation.'];
    return undefined;
  }
  return uuidOut(hex);
}

/** The body of `POST /images/import/`: the field errors, or the validated data. */
function validateImport(body: Record<string, unknown>): {
  paths: string[];
  folderId: string | null;
  tagIds: number[];
  id: string | undefined;
} {
  const errors: Record<string, unknown> = {};
  const paths: string[] = [];
  const raw = body.paths;
  if (raw === undefined) errors.paths = ['This field is required.'];
  else if (raw === null) errors.paths = ['This field may not be null.'];
  else if (!Array.isArray(raw))
    errors.paths = [
      `Expected a list of items but got type "${typeof raw === 'string' ? 'str' : typeof raw === 'object' ? 'dict' : typeof raw}".`,
    ];
  else if (raw.length < 1) errors.paths = ['Ensure this field has at least 1 elements.'];
  else if (raw.length > MAX_PATHS)
    errors.paths = [`Ensure this field has no more than ${MAX_PATHS} elements.`];
  else {
    const child: Record<string, string[]> = {};
    raw.forEach((value, i) => {
      if (typeof value !== 'string' && typeof value !== 'number')
        child[String(i)] = ['Not a valid string.'];
      else {
        const text = String(value);
        if (text.trim() === '') child[String(i)] = ['This field may not be blank.'];
        else if (text.length > 4096) child[String(i)] = [lengthError(4096)];
        else paths.push(text);
      }
    });
    if (Object.keys(child).length) errors.paths = child;
  }
  const target = targetFields(body, errors);
  const id = transferField(body, errors);
  if (Object.keys(errors).length) throw new FieldErrors(errors);
  return { paths, ...target, id };
}

/** The call runs as long as the work takes; the app closing, or the shell, cuts the connection. */
function goneOf(request: FastifyRequest): () => boolean {
  const { socket } = request.raw;
  return () => socket?.destroyed === true;
}

export function registerMain(app: FastifyInstance, ctx: LibraryContext): void {
  const { db } = ctx.deps;
  const guards = [requireMain(), requireSession(ctx.deps), requireOrg(ctx.deps)];

  /** The folder and tags an import goes into, each checked against the organization. */
  const targetOf = async (orgId: number, data: { folderId: string | null; tagIds: number[] }) => {
    let folderId: string | null = null;
    if (data.folderId) {
      const folder = await db
        .selectFrom('images_folder')
        .select('id')
        .where('id', '=', data.folderId)
        .where('organization_id', '=', orgId)
        .executeTakeFirst();
      if (!folder) throw new HttpError(404, 'folder_not_found', 'Folder not found.');
      folderId = folder.id;
    }
    const tagIds = [...new Set(data.tagIds)];
    const tags = tagIds.length
      ? await db
          .selectFrom('images_tag')
          .select('id')
          .where('id', 'in', tagIds)
          .where('organization_id', '=', orgId)
          .execute()
      : [];
    if (tags.length !== tagIds.length) throw new HttpError(404, 'tag_not_found', 'Tag not found.');
    return { folderId, tagIds };
  };

  // The main token is looked at before the body too: only the shell's main process may send one this large
  const paths = { preHandler: guards, onRequest: requireMain(), bodyLimit: MAX_IMPORT_BODY };
  app.post('/api/v1/images/import/', paths, async (request) => {
    const data = validateImport(bodyOf(request));
    const orgId = request.org!.id;
    const { folderId, tagIds } = await targetOf(orgId, data);
    const transfer = ctx.transfers.begin({ id: data.id, gone: goneOf(request) });
    try {
      transfer.report(0, data.paths.length);
      const results = [];
      let stopped: 'cancelled' | 'folder_not_found' | null = null;
      // One result for each path that was tried, in order: a stopped import has fewer results than paths.
      for (const [index, path] of data.paths.entries()) {
        if (transfer.cancelled()) {
          stopped = 'cancelled';
          break;
        }
        if (await folderGone(ctx, orgId, folderId)) {
          stopped = 'folder_not_found';
          break;
        }
        const one = await importPath(ctx, {
          orgId,
          userId: request.principal!.userId,
          index,
          path,
          folderId,
          tagIds,
        });
        // deleted while this file was being stored: it is not this file that is at fault
        if (one.code === 'folder_not_found') {
          stopped = 'folder_not_found';
          break;
        }
        results.push(one);
        transfer.step();
      }
      return { results, stopped };
    } finally {
      transfer.end();
    }
  });

  app.post('/api/v1/images/import-folder/', { preHandler: guards }, async (request) => {
    const body = bodyOf(request);
    const errors: Record<string, unknown> = {};
    const found = pathField(body.path);
    if ('errors' in found) errors.path = found.errors;
    const data = targetFields(body, errors);
    const id = transferField(body, errors);
    if (Object.keys(errors).length || !('text' in found)) throw new FieldErrors(errors);
    const orgId = request.org!.id;
    const target = await targetOf(orgId, data);
    const transfer = ctx.transfers.begin({ id, gone: goneOf(request) });
    try {
      const result = await importFolder(ctx, {
        orgId,
        userId: request.principal!.userId,
        folder: found.text,
        ...target,
        tracker: transfer,
      });
      ctx.deps.log(
        JSON.stringify({
          event: 'import_folder',
          found: result.found,
          imported: result.imported,
          duplicates: result.duplicates,
          already_present: result.already_present,
          refused: result.refused_total,
          skipped: result.skipped,
          stopped: result.stopped,
        }),
      );
      return result;
    } catch (error) {
      if (error instanceof ScanError) {
        ctx.deps.log(JSON.stringify({ event: 'import_folder', code: error.code }));
        throw new HttpError(
          SCAN_STATUS[error.code] ?? 400,
          error.code,
          `The folder was refused (${error.code}).`,
        );
      }
      throw error;
    } finally {
      transfer.end();
    }
  });

  const bundleRoute = (operation: 'export' | 'import') => async (request: FastifyRequest) => {
    const body = bodyOf(request);
    const errors: Record<string, unknown> = {};
    const found = pathField(body.path);
    if ('errors' in found) errors.path = found.errors;
    const id = transferField(body, errors);
    if (Object.keys(errors).length || !('text' in found)) throw new FieldErrors(errors);
    const target = found.text;
    const transfer = ctx.transfers.begin({ id, gone: goneOf(request) });
    try {
      const result =
        operation === 'export'
          ? await exportLibrary(ctx, request.org!.id, target, transfer)
          : await importLibrary(ctx, request.org!.id, request.principal!.userId, target, transfer);
      ctx.deps.log(
        `Library ${operation}: org ${request.org!.id}, ${JSON.stringify(result.counts)}`,
      );
      return result;
    } catch (error) {
      if (error instanceof BundleError) {
        ctx.deps.log(`Library ${operation} refused: ${error.code}`);
        throw new HttpError(
          BUNDLE_STATUS[error.code] ?? 400,
          error.code,
          error.code === 'cancelled'
            ? 'The export was cancelled. No file was written.'
            : `The library bundle was refused (${error.code}).`,
        );
      }
      throw error;
    } finally {
      transfer.end();
    }
  };
  app.post('/api/v1/library/export/', { preHandler: guards }, bundleRoute('export'));
  app.post('/api/v1/library/import/', { preHandler: guards }, bundleRoute('import'));
}
