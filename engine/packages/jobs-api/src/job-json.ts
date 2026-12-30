// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The JSON of jobs (a job, a batch's run and the progress percentage), shared by the jobs routes and the batch's
// runs.
import type { Selectable } from 'kysely';
import type { Db, ProcessingProcessingjobTable } from '@imageprep/db';
import { apiDate, liveImageCount, parseJson, uuidOut } from '@imageprep/library-api';
import { roundToDigits } from '@imageprep/pixels';

export type JobRow = Selectable<ProcessingProcessingjobTable>;

/** `_compute_progress_percent`: the running image counts by its share done, below 100 until the job ends. */
export function progressPercent(job: JobRow): number {
  if (job.total_images === 0) return 0;
  if (['completed', 'failed', 'partial'].includes(job.status)) return 100;
  const processed = job.completed_images + job.failed_images;
  if (job.status !== 'running' || !job.image_progress) {
    return roundToDigits((processed / job.total_images) * 100, 1);
  }
  return Math.min(
    99.9,
    roundToDigits(((processed + job.image_progress) / job.total_images) * 100, 1),
  );
}

/** How many pictures a job has: its own count, which it gets when it starts, or what it will find then (`processBatch`). */
async function pictures(db: Db, job: JobRow): Promise<number> {
  if (job.status !== 'pending' || job.total_images > 0) return job.total_images;
  const named = parseJson<{ image_ids?: unknown }>(job.options_snapshot, {}).image_ids;
  if (Array.isArray(named) && named.length > 0) return named.length;
  return job.batch_id ? liveImageCount(db, job.batch_id) : 0;
}

/** More jobs than ever end in one go of the queue: what is older no longer counts. */
const MOST_ENDED = 200;

/**
 * What share of the pictures asked for is done, 0 to 1, over the profile's queue as a whole; null when no job runs or
 * waits. The jobs of one unbroken run of the queue count together, the ended ones included, so that the share doesn't go
 * back when the next one starts. For the shell's mark on the taskbar and the Dock: a number, as the queue is the profile's
 * and no organization's.
 */
export async function queueProgress(db: Db): Promise<number | null> {
  const jobs = db.selectFrom('processing_processingjob').selectAll();
  const open = await jobs.where('status', 'in', ['pending', 'running']).execute();
  if (open.length === 0) return null;
  let [all, done] = [0, 0];
  for (const job of open) {
    all += await pictures(db, job);
    done += job.completed_images + job.failed_images + job.image_progress;
  }
  // From the last to end backwards: each that ended while one of these was already asked for is of the same run
  let since = open.map((job) => job.created_at).reduce((a, b) => (a < b ? a : b));
  const ended = await db
    .selectFrom('processing_processingjob')
    .select(['total_images', 'created_at', 'completed_at'])
    .where('status', 'in', ['completed', 'failed', 'partial'])
    .where('completed_at', 'is not', null)
    .orderBy('completed_at', 'desc')
    .limit(MOST_ENDED)
    .execute();
  for (const job of ended) {
    if (job.completed_at! < since) break;
    all += job.total_images;
    done += job.total_images;
    if (job.created_at < since) since = job.created_at;
  }
  return all === 0 ? 0 : Math.min(1, done / all);
}

/** The usernames and preset names a page of jobs shows, in two queries. */
export async function jobNames(
  db: Db,
  jobs: readonly JobRow[],
): Promise<{ user(id: number | null): string | null; preset(id: string | null): string | null }> {
  const userIds = [...new Set(jobs.map((j) => j.created_by_id).filter((v) => v !== null))];
  const presetIds = [...new Set(jobs.map((j) => j.preset_id).filter((v) => v !== null))];
  const users = userIds.length
    ? await db
        .selectFrom('auth_user')
        .select(['id', 'username'])
        .where('id', 'in', userIds)
        .execute()
    : [];
  const presets = presetIds.length
    ? await db
        .selectFrom('processing_processingpreset')
        .select(['id', 'name'])
        .where('id', 'in', presetIds)
        .execute()
    : [];
  const userBy = new Map(users.map((u) => [u.id, u.username]));
  const presetBy = new Map(presets.map((p) => [p.id, p.name]));
  return {
    user: (id) => (id === null ? null : (userBy.get(id) ?? null)),
    preset: (id) => (id === null ? null : (presetBy.get(id) ?? null)),
  };
}

/** One job as the API shows it. */
export function jobJson(job: JobRow, names: Awaited<ReturnType<typeof jobNames>>) {
  return {
    id: uuidOut(job.id),
    name: job.name,
    organization: job.organization_id,
    created_by: job.created_by_id,
    created_by_username: names.user(job.created_by_id),
    batch: job.batch_id === null ? null : uuidOut(job.batch_id),
    preset: job.preset_id === null ? null : uuidOut(job.preset_id),
    preset_name: names.preset(job.preset_id),
    options_snapshot: parseJson(job.options_snapshot, {}),
    status: job.status,
    total_images: job.total_images,
    completed_images: job.completed_images,
    failed_images: job.failed_images,
    progress_percent: progressPercent(job),
    stage: job.stage,
    image_progress: job.image_progress,
    image_eta_seconds: job.image_eta_seconds,
    error_summary: parseJson(job.error_summary, []),
    started_at: apiDate(job.started_at),
    completed_at: apiDate(job.completed_at),
    created_at: apiDate(job.created_at),
  };
}

/** One entry per job of a batch, with its output count. */
export function batchRunJson(
  job: JobRow,
  names: Awaited<ReturnType<typeof jobNames>>,
  outputCount: number,
) {
  return {
    id: uuidOut(job.id),
    name: job.name,
    created_by_username: names.user(job.created_by_id),
    preset_name: names.preset(job.preset_id),
    options_snapshot: parseJson(job.options_snapshot, {}),
    status: job.status,
    total_images: job.total_images,
    completed_images: job.completed_images,
    failed_images: job.failed_images,
    progress_percent: progressPercent(job),
    output_count: outputCount,
    started_at: apiDate(job.started_at),
    completed_at: apiDate(job.completed_at),
    created_at: apiDate(job.created_at),
  };
}
