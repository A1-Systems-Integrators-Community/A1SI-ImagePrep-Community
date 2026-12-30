// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// /jobs/ other than create: the list, the detail, rename, delete,
// cancel, the upscale estimate, the outputs ZIP and bulk delete. Every query filters on the active organization.
// There is no PUT, so it is a 405 (`http`'s not-found handler answers it).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { coerceChar, HttpError, trimSpace } from '@imageprep/contract';
import { toDbDate, tx } from '@imageprep/db';
import {
  FieldErrors,
  parse,
  permissionDenied,
  requireMain,
  requireOrg,
  requireSession,
} from '@imageprep/http';
import {
  ArchiveNames,
  contentDisposition,
  outputName,
  paginate,
  uuidOut,
  zipName,
} from '@imageprep/library-api';
import { parseWholeNumber } from '@imageprep/pixels';
import { zipStream, type StreamEntry } from '@imageprep/storage';
import { eachChunk, inChunks } from '../chunks.js';
import type { JobsApiContext } from '../context.js';
import { jobJson, jobNames, queueProgress, type JobRow } from '../job-json.js';

const TERMINAL = ['completed', 'failed', 'cancelled', 'partial'] as const;
const NO_JOB = 'No ProcessingJob matches the given query.';
const ADMIN_ONLY = 'You must be an admin or owner of this organization.';
const SUPPORTED_SCALES = [2, 3, 4] as const;
export const CALIBRATE_TASK = 'processing.calibrate_upscale';
/** `CALIBRATION_COOLDOWN`: a finished measurement is not queued again for ten minutes. */
export const CALIBRATION_COOLDOWN_MS = 10 * 60 * 1000;

/** Seams for tests only: what runs between the cancel's load of the job and its conditional update. */
export const jobSeams: { afterLoad: (() => Promise<void>) | null } = { afterLoad: null };

const HEX_INT_TEXT = /^([+-]?)(?:0[xX])?_?([0-9a-fA-F]+(?:_[0-9a-fA-F]+)*)$/;

/**
 * A UUID from a URL, a query string or a JSON body: a string (`urn:` and `uuid:` dropped, braces stripped, hyphens
 * removed, 32 characters, then base 16, which takes surrounding whitespace, a sign, a `0x` prefix and underscores) or
 * an integer (a bool is one). The database form (32 hex digits), or null.
 */
export function parseUuid(value: unknown): string | null {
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

/** The last value of a repeated query parameter (the app's query parser keeps it). */
function queryValue(request: FastifyRequest, name: string): string | undefined {
  return (request.query as Record<string, string | undefined>)[name];
}

/** Whether a JSON value counts as set: empty arrays and objects do not, nor do null, false, 0 and ''. */
function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (value !== null && typeof value === 'object') return Object.keys(value).length > 0;
  return Boolean(value);
}

export function registerJobs(app: FastifyInstance, ctx: JobsApiContext): void {
  const { db } = ctx.deps;
  const guards = [requireSession(ctx.deps), requireOrg(ctx.deps)];

  // What the shell asks before it quits on a closed window, and for its mark on the taskbar. The main token alone,
  // as a transfer's progress: it answers after a lock. The queue is the profile's, so no organization; it names nothing.
  app.get('/api/v1/library/busy/', { preHandler: [requireMain()] }, async () => ({
    busy: await ctx.jobs.busy(),
    progress: await queueProgress(db),
  }));
  const orgOf = (request: FastifyRequest) => request.org!.id;
  const resolveOrg = requireOrg(ctx.deps);
  /** The organization membership with the owner or admin role; one message for every refusal. */
  const adminGuards = [
    requireSession(ctx.deps),
    async (request: FastifyRequest) => {
      try {
        await resolveOrg(request);
      } catch (error) {
        if (error instanceof HttpError && error.status === 403) throw permissionDenied(ADMIN_ONLY);
        throw error;
      }
      if (request.org!.role !== 'owner' && request.org!.role !== 'admin') {
        throw permissionDenied(ADMIN_ONLY);
      }
    },
  ];

  /** The organization's job, or a 404 ("Not found." for an id that is not a UUID). */
  const findJob = async (request: FastifyRequest, raw: string): Promise<JobRow> => {
    const id = parseUuid(raw);
    if (id === null) throw new HttpError(404, null, 'Not found.');
    const row = await db
      .selectFrom('processing_processingjob')
      .selectAll()
      .where('id', '=', id)
      .where('organization_id', '=', orgOf(request))
      .executeTakeFirst();
    if (!row) throw new HttpError(404, null, NO_JOB);
    return row;
  };

  const serialize = async (rows: JobRow[]) => {
    const names = await jobNames(db, rows);
    return rows.map((row) => jobJson(row, names));
  };

  /** Deletes the jobs' outputs (rows, then their files, best effort, as the `post_delete` handler), history and rows. */
  const deleteJobs = async (jobIds: string[]): Promise<void> => {
    if (jobIds.length === 0) return;
    const keys = await tx(db, async (trx) => {
      // the lists grow with the data (a job of 1,000 images has thousands of outputs): chunked
      const outputs = await inChunks(jobIds, (chunk) =>
        trx
          .selectFrom('images_outputimage')
          .select(['id', 'file'])
          .where('job_id', 'in', chunk)
          .execute(),
      );
      const outputIds = outputs.map((o) => o.id);
      // `history.output` is SET_NULL for the rows of other jobs
      await eachChunk(outputIds, async (chunk) => {
        await trx
          .updateTable('processing_processinghistory')
          .set({ output_id: null })
          .where('output_id', 'in', chunk)
          .execute();
        await trx.deleteFrom('images_outputimage').where('id', 'in', chunk).execute();
      });
      await eachChunk(jobIds, async (chunk) => {
        await trx.deleteFrom('processing_processinghistory').where('job_id', 'in', chunk).execute();
        await trx.deleteFrom('processing_processingjob').where('id', 'in', chunk).execute();
      });
      return outputs.map((o) => o.file).filter((f) => f);
    });
    for (const key of keys) {
      await ctx.files.delete(key).catch(() => undefined);
    }
  };

  // ---- list ---------------------------------------------------------------------------------------------

  app.get('/api/v1/jobs/', { preHandler: guards }, async (request) => {
    const orgId = orgOf(request);
    const status = queryValue(request, 'status');
    const batchParam = queryValue(request, 'batch_id');
    let batchId: string | null = null;
    if (batchParam) {
      batchId = parseUuid(batchParam);
      // A value that is not a UUID is a 400 (accepted.json A-J11)
      if (batchId === null) throw new FieldErrors({ batch_id: ['Must be a valid UUID.'] });
    }
    const page = await paginate<JobRow>(request, async ({ reverse, position, offset, limit }) => {
      let query = db
        .selectFrom('processing_processingjob')
        .selectAll()
        .where('organization_id', '=', orgId);
      if (status) query = query.where('status', '=', status);
      if (batchId !== null) query = query.where('batch_id', '=', batchId);
      if (position !== null) query = query.where('created_at', reverse ? '>' : '<', position);
      return query
        .orderBy('created_at', reverse ? 'asc' : 'desc')
        .orderBy('id', reverse ? 'asc' : 'desc')
        .offset(offset)
        .limit(limit)
        .execute();
    });
    return { next: page.next, previous: page.previous, results: await serialize(page.rows) };
  });

  // ---- the upscale estimate -----------------------------------------------------------------------------

  /** `_queue_calibration`: at most once while one waits, and once in ten minutes after one ends. */
  const queueCalibration = async (): Promise<'calibrating' | 'unavailable'> => {
    return tx(db, async (trx) => {
      const waiting = await trx
        .selectFrom('taskqueue_queuedtask')
        .select('id')
        .where('name', '=', CALIBRATE_TASK)
        .where('status', 'in', ['queued', 'running'])
        .executeTakeFirst();
      if (waiting) return 'calibrating';
      const since = toDbDate(new Date(ctx.deps.clock.now().getTime() - CALIBRATION_COOLDOWN_MS));
      const last = await trx
        .selectFrom('taskqueue_queuedtask')
        .select(['status', 'result'])
        .where('name', '=', CALIBRATE_TASK)
        .where('finished_at', '>=', since)
        .orderBy('finished_at', 'desc')
        .executeTakeFirst();
      if (last) {
        let result: unknown;
        try {
          result = last.result === null ? null : JSON.parse(last.result);
        } catch {
          result = null;
        }
        const skipped =
          result !== null &&
          typeof result === 'object' &&
          !Array.isArray(result) &&
          (result as Record<string, unknown>).status === 'skipped';
        return skipped || last.status === 'failed' ? 'unavailable' : 'calibrating';
      }
      await ctx.jobs.enqueue(CALIBRATE_TASK, [], { db: trx });
      return 'calibrating';
    });
  };

  app.get('/api/v1/jobs/estimate/', { preHandler: guards }, async (request) => {
    const read = (name: string): number | null => {
      const value = queryValue(request, name);
      return value === undefined ? null : parseWholeNumber(value);
    };
    const width = read('width');
    const height = read('height');
    const scale = read('scale');
    if (width === null || height === null || scale === null || width < 1 || height < 1) {
      throw new HttpError(
        400,
        'invalid_size',
        'width, height and scale are required whole numbers; the size is at least 1.',
      );
    }
    const scales = ctx.estimate?.scales ?? SUPPORTED_SCALES;
    if (!scales.includes(scale)) {
      throw new HttpError(
        400,
        'unsupported_scale',
        `scale must be one of [${[...scales].sort((a, b) => a - b).join(', ')}].`,
      );
    }
    if (!ctx.estimate) throw new HttpError(503, null, 'The upscale estimate is not available.');
    let result: Record<string, unknown>;
    try {
      result = { ...ctx.estimate.estimate(width, height, scale) };
    } catch (error) {
      if (error instanceof RangeError) throw new HttpError(400, 'output_too_large', error.message);
      throw error;
    }
    result.calibrating = false;
    if (result.backend === 'realesrgan' && !result.calibrated) {
      result.calibrating = (await queueCalibration()) === 'calibrating';
      if (!result.calibrating) {
        // the measurement found no usable model: the job would use Lanczos too
        Object.assign(result, {
          backend: 'lanczos',
          reason_code: 'model_failed',
          reason: 'the upscale model could not be loaded on this machine',
          tiles: 0,
          seconds: 1,
          seconds_min: 0,
          seconds_max: 2,
          calibrated: true,
        });
      }
    }
    return result;
  });

  // ---- bulk delete ----------------------------------------------------------------------------------------

  app.post('/api/v1/jobs/bulk-delete/', { preHandler: guards }, async (request) => {
    // A body that is not an object, a value that is not a list, a string or an object, and an id that is not a UUID
    // are 400s (accepted.json A-J12).
    const body = parse(z.looseObject({}), request.body === undefined ? {} : request.body);
    const value: unknown = body.job_ids ?? [];
    if (!truthy(value)) throw new HttpError(400, null, 'job_ids required.');
    // `id__in=job_ids` iterates the value (a string's characters, a mapping's keys)
    let items: unknown[];
    if (Array.isArray(value)) items = value;
    else if (typeof value === 'string') items = [...value];
    else if (typeof value === 'object') items = Object.keys(value as object);
    else throw new FieldErrors({ job_ids: ['Must be a valid UUID.'] });
    const ids: string[] = [];
    for (const item of items) {
      const id = parseUuid(item);
      if (id === null) throw new FieldErrors({ job_ids: ['Must be a valid UUID.'] });
      ids.push(id);
    }
    const jobs = await inChunks(ids, (chunk) =>
      db
        .selectFrom('processing_processingjob')
        .select('id')
        .where('id', 'in', chunk)
        .where('organization_id', '=', orgOf(request))
        .where('status', 'in', [...TERMINAL])
        .execute(),
    );
    await deleteJobs(jobs.map((j) => j.id));
    ctx.deps.log(
      `Bulk-deleted ${jobs.length} processing jobs by user ${request.principal!.userId}`,
    );
    return { deleted: jobs.length };
  });

  // ---- one job --------------------------------------------------------------------------------------------

  app.get<{ Params: { id: string } }>(
    '/api/v1/jobs/:id/',
    { preHandler: guards },
    async (request) => (await serialize([await findJob(request, request.params.id)]))[0],
  );

  app.patch<{ Params: { id: string } }>(
    '/api/v1/jobs/:id/',
    { preHandler: guards },
    async (request) => {
      const job = await findJob(request, request.params.id);
      // Partial update: only `name` is writable; read-only fields in the body are ignored
      const data = parse(
        z.object({ name: coerceChar({ max: 255, blank: true }).optional() }).loose(),
        request.body,
      );
      if (data.name !== undefined) {
        await db
          .updateTable('processing_processingjob')
          .set({ name: data.name })
          .where('id', '=', job.id)
          .where('organization_id', '=', orgOf(request))
          .execute();
        job.name = data.name;
      }
      return (await serialize([job]))[0];
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/jobs/:id/',
    { preHandler: guards },
    async (request, reply: FastifyReply) => {
      const job = await findJob(request, request.params.id);
      if (!(TERMINAL as readonly string[]).includes(job.status)) {
        // A validation error that is a plain string: the body is a list
        return reply
          .code(400)
          .send([`Cannot delete a job with status '${job.status}'. Cancel it first.`]);
      }
      await deleteJobs([job.id]);
      ctx.deps.log(
        `Processing job ${uuidOut(job.id)} deleted by user ${request.principal!.userId}`,
      );
      return reply.code(204).send();
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/jobs/:id/cancel/',
    { preHandler: adminGuards },
    async (request) => {
      const job = await findJob(request, request.params.id);
      await jobSeams.afterLoad?.();
      const now = toDbDate(ctx.deps.clock.now());
      // One conditional UPDATE decides: a job that finished (or was cancelled) since it was loaded changes nothing
      const changed = await db
        .updateTable('processing_processingjob')
        .set({
          status: 'cancelled',
          completed_at: now,
          stage: 'Cancelled',
          image_progress: 0,
          image_eta_seconds: null,
        })
        .where('id', '=', job.id)
        .where('organization_id', '=', orgOf(request))
        .where('status', 'in', ['pending', 'running'])
        .executeTakeFirst();
      const fresh = await findJob(request, request.params.id);
      if (!Number(changed.numUpdatedRows)) {
        throw new HttpError(
          400,
          'job_not_cancellable',
          `Cannot cancel a job with status '${fresh.status}'.`,
        );
      }
      // The task's own check stops it; the stamp also has the supervisor abort the task's signal at its next look
      await ctx.jobs.requestCancel('processing.process_single_image', uuidOut(job.id));
      ctx.deps.log(
        `Processing job ${uuidOut(job.id)} cancelled by user ${request.principal!.userId}`,
      );
      return (await serialize([fresh]))[0];
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/jobs/:id/download/',
    { preHandler: guards },
    async (request, reply) => {
      const job = await findJob(request, request.params.id);
      // Oldest first, so when two images share a filename the first keeps its name; a deleted image's outputs stay out
      const outputs = await db
        .selectFrom('images_outputimage as o')
        .innerJoin('images_image as i', 'i.id', 'o.source_id')
        .selectAll('o')
        .select(['i.filename as source_filename', 'i.file as source_file'])
        .where('o.job_id', '=', job.id)
        .where('i.is_deleted', '=', 0)
        .orderBy('o.created_at')
        .orderBy('o.id')
        .execute();
      if (outputs.length === 0) throw new HttpError(404, null, 'No output images for this job.');
      const names = new ArchiveNames();
      const entries: StreamEntry[] = [];
      for (const o of outputs) {
        if (!o.file) continue;
        const image = {
          pk: uuidOut(o.source_id),
          filename: o.source_filename,
          file: o.source_file,
        };
        entries.push({
          name: names.claim(outputName(image, o)),
          size: o.file_size,
          method: 'deflate',
          open: async () => (await ctx.files.openSized(o.file)).stream,
        });
      }
      const filename = zipName(job.name || `job-${uuidOut(job.id).slice(0, 8)}`, '_outputs');
      return reply
        .headers({
          'Content-Type': 'application/zip',
          'Content-Disposition': contentDisposition(filename, { asAttachment: true }),
        })
        .send(
          zipStream(entries, {
            onSkip: () => ctx.deps.log('A file could not be added to a ZIP and was left out'),
          }),
        );
    },
  );
}
