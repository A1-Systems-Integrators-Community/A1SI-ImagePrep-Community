// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Rows the job-route tests need, inserted directly (the create route and the task bodies are other packages').
import { toDbDate } from '@imageprep/db';
import { presetDefaults } from '../src/platform-presets.js';
import { dbTime, hex, type TestApi } from './helpers.js';

export async function insertPreset(
  api: TestApi,
  fields: { org?: number | null; name?: string; isSystem?: boolean } = {},
): Promise<string> {
  const id = hex();
  const now = dbTime();
  await api.db
    .insertInto('processing_processingpreset')
    .values({
      ...presetDefaults(now),
      id,
      name: fields.name ?? 'Test Preset',
      is_system: fields.isSystem ? 1 : 0,
      organization_id: fields.org === undefined ? 1 : fields.org,
      output_format: 'jpeg',
      quality: 85,
    })
    .execute();
  return id;
}

export async function insertJob(
  api: TestApi,
  fields: {
    org?: number;
    status?: string;
    name?: string;
    presetId?: string | null;
    batchId?: string | null;
    total?: number;
    completed?: number;
    snapshot?: unknown;
  } = {},
): Promise<string> {
  const id = hex();
  await api.db
    .insertInto('processing_processingjob')
    .values({
      id,
      name: fields.name ?? '',
      options_snapshot: JSON.stringify(fields.snapshot ?? {}),
      status: fields.status ?? 'pending',
      total_images: fields.total ?? 0,
      completed_images: fields.completed ?? 0,
      failed_images: 0,
      error_summary: '[]',
      started_at: null,
      completed_at: null,
      created_at: dbTime(),
      batch_id: fields.batchId ?? null,
      created_by_id: (fields.org ?? 1) === 1 ? 1 : null,
      organization_id: fields.org ?? 1,
      preset_id: fields.presetId ?? null,
    })
    .execute();
  return id;
}

/** An output of `jobId` for `imageId`; with `data`, its file is put in the library under `file`. */
export async function insertOutput(
  api: TestApi,
  jobId: string | null,
  imageId: string,
  fields: { file?: string; data?: Buffer; label?: string; format?: string } = {},
): Promise<string> {
  const id = hex();
  const file = fields.file ?? `1/outputs/${imageId}/${id}.jpeg`;
  if (fields.data && file) await api.lib.put(file, fields.data);
  await api.db
    .insertInto('images_outputimage')
    .values({
      id,
      kind: 'variant',
      file,
      preset_label: fields.label ?? '400x400',
      format: fields.format ?? 'jpeg',
      width: 400,
      height: 400,
      file_size: fields.data?.length ?? 1024,
      quality: null,
      ai_detection_score: null,
      ai_detection_engine: '',
      ai_score_details: '[]',
      quality_metrics: '{}',
      exif_data: '{}',
      created_at: dbTime(),
      job_id: jobId,
      source_id: imageId,
    })
    .execute();
  return id;
}

export async function insertHistory(
  api: TestApi,
  jobId: string,
  imageId: string,
  outputId: string | null = null,
): Promise<string> {
  const id = hex();
  await api.db
    .insertInto('processing_processinghistory')
    .values({
      id,
      operation: 'resize',
      parameters: JSON.stringify({ width: 400, height: 400 }),
      status: 'success',
      error_message: '',
      duration_ms: null,
      created_at: dbTime(),
      image_id: imageId,
      output_id: outputId,
      job_id: jobId,
    })
    .execute();
  return id;
}

/** A queue row as the supervisor leaves it while a task runs. */
export async function insertRunningTask(
  api: TestApi,
  name: string,
  args: unknown[],
): Promise<string> {
  const id = hex();
  const now = toDbDate(new Date());
  await api.db
    .insertInto('taskqueue_queuedtask')
    .values({
      id,
      name,
      queue: 'pipeline',
      args: JSON.stringify(args),
      kwargs: '{}',
      status: 'running',
      run_at: now,
      soft_time_limit: 1,
      time_limit: 2,
      retries: 0,
      crashes: 0,
      kill_reason: '',
      group: null,
      callback: null,
      result: null,
      created_at: now,
      started_at: now,
      finished_at: null,
      cancel_requested_at: null,
    })
    .execute();
  return id;
}

export async function jobRow(api: TestApi, id: string) {
  return api.db
    .selectFrom('processing_processingjob')
    .selectAll()
    .where('id', '=', id)
    .executeTakeFirst();
}
