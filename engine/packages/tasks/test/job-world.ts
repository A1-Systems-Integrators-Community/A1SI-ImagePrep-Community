// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// A small world for the task bodies: a database, a library, a queue whose "workers" are the pipeline handler run in this
// process (the confined child is `worker-child.test.ts`), and the real task registrations.
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { RunIn } from '@imageprep/contract';
import { migrate, openDatabase, toDbDate, type Db } from '@imageprep/db';
import { createJobs, type Jobs } from '@imageprep/jobs';
import type { LibraryContext } from '@imageprep/library-api';
import { ProcError } from '@imageprep/procs';
import { createLibrary } from '@imageprep/storage';
import {
  createImageRun,
  pipelineHandler,
  registerLibraryTasks,
  type ImagePart,
  type ImageRun,
  type PipelineModule,
  type UpscaleSupport,
} from '../src/index.js';
import { dashed, hex, insertOrg, photo } from './helpers.js';

export interface Call {
  kind: string;
  payload: Record<string, unknown>;
}

/** `RunIn` for the `pipeline` kind, run in this process on a private folder (inputs staged, outputs collected). */
export function inProcessRunIn(calls: Call[], modules: readonly PipelineModule[] = []): RunIn {
  return async (kind, payload, limits) => {
    calls.push({ kind, payload: payload as Record<string, unknown> });
    if (kind !== 'pipeline') throw new Error(`no ${kind} worker in this test`);
    const folder = mkdtempSync(path.join(os.tmpdir(), 'imageprep-job-'));
    try {
      for (const input of limits.inputs ?? []) {
        const target = path.join(folder, input.name);
        if (input.data) writeFileSync(target, input.data);
        else cpSync(input.source!, target);
      }
      let result: unknown;
      try {
        result = await pipelineHandler(folder, modules)(payload, {
          signal: limits.signal ?? new AbortController().signal,
          progress: (value: number) => limits.onProgress?.(value),
          log: () => {},
        });
      } catch (error) {
        // as the child reports it: the message, and the refusal code only when it is of the allowed form
        const { message, code } = error as { message?: string; code?: unknown };
        throw new ProcError(
          'failed',
          message ?? 'failed',
          typeof code === 'string' && /^[a-z][a-z0-9_]{0,47}$/.test(code) ? code : undefined,
        );
      }
      await limits.collect?.((name) => path.join(folder, name));
      return result as never;
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };
}

export const noUpscale = (): UpscaleSupport => ({
  estimate: { scales: [2, 3, 4], estimate: () => ({}) },
  setting: { cpus: 1, threads: 1, workers: 1, provider: 'cpu' },
  config: () => {
    throw new Error('no upscale in this world');
  },
  available: false,
  limits: () => [90, 120],
  observe: () => undefined,
  register: () => undefined,
});

export interface World {
  db: Db;
  jobs: Jobs;
  dir: string;
  files: ReturnType<typeof createLibrary>;
  calls: Call[];
  run: ImageRun;
  logs: string[];
  /** Stores a photo and its row; returns the 32-hex id. */
  addImage(options?: {
    org?: number;
    data?: Buffer;
    name?: string;
    createdAt?: Date;
    deleted?: Date;
    hash?: string;
  }): Promise<string>;
  addJob(
    options: Record<string, unknown>,
    imageIds: string[],
    org?: number,
    status?: string,
  ): Promise<string>;
  close(): Promise<void>;
}

export async function world(
  options: {
    upscale?: UpscaleSupport;
    runIn?: (calls: Call[]) => RunIn;
    /** The host halves of the modules, and their worker halves. */
    parts?: readonly ImagePart[];
    modules?: readonly PipelineModule[];
    /** The time the library's tasks go by. */
    now?: Date;
  } = {},
): Promise<World> {
  const db = await openDatabase({ path: ':memory:' });
  migrate(db);
  await insertOrg(db, 1);
  await insertOrg(db, 2);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-world-'));
  mkdirSync(path.join(dir, 'tmp'), { recursive: true });
  const files = createLibrary({ root: path.join(dir, 'library') });
  await files.start();
  const calls: Call[] = [];
  const logs: string[] = [];
  const jobs = createJobs({
    db,
    schedules: {},
    log: (l) => logs.push(l),
    runIn: (options.runIn ?? ((c) => inProcessRunIn(c, options.modules)))(calls),
  });
  const run = createImageRun({
    db,
    files,
    upscale: options.upscale ?? noUpscale(),
    tempRoot: path.join(dir, 'tmp'),
    pipelineSlots: 1,
    ...(options.parts ? { parts: options.parts } : {}),
    log: (l) => logs.push(l),
  });
  run.register(jobs);
  const now = () => options.now ?? new Date();
  registerLibraryTasks(jobs, {
    db,
    files,
    tempRoot: path.join(dir, 'tmp'),
    ...(options.parts ? { parts: options.parts } : {}),
    now,
    // what the retention code reads of it
    libraryContext: () =>
      ({
        deps: { db, clock: { now }, log: () => {} },
        files,
        parts: [],
      }) as unknown as LibraryContext,
  });

  return {
    db,
    jobs,
    dir,
    files,
    calls,
    run,
    logs,
    async addImage(o = {}) {
      const org = o.org ?? 1;
      const id = hex();
      const name = o.name ?? 'photo.jpg';
      const key = `${org}/${dashed(id)}/${name}`;
      await files.put(key, o.data ?? (await photo()));
      await db
        .insertInto('images_image')
        .values({
          id,
          file: key,
          filename: name,
          content_type: 'image/jpeg',
          file_size: 1,
          content_hash: o.hash ?? '',
          width: 96,
          height: 64,
          ai_detection_score: null,
          ai_detection_engine: '',
          ai_score_updated_at: null,
          ai_score_details: '[]',
          exif_data: '{}',
          notes: '',
          is_deleted: o.deleted ? 1 : 0,
          deleted_at: o.deleted ? toDbDate(o.deleted) : null,
          created_at: toDbDate(o.createdAt ?? new Date('2026-05-01T12:00:00Z')),
          folder_id: null,
          organization_id: org,
          uploaded_by_id: null,
        })
        .execute();
      return id;
    },
    async addJob(snapshot, imageIds, org = 1, status = 'pending') {
      const id = hex();
      await db
        .insertInto('processing_processingjob')
        .values({
          id,
          name: 'job',
          options_snapshot: JSON.stringify({ ...snapshot, image_ids: imageIds.map(dashed) }),
          status,
          total_images: 0,
          completed_images: 0,
          failed_images: 0,
          error_summary: '[]',
          started_at: null,
          completed_at: null,
          created_at: toDbDate(new Date()),
          batch_id: null,
          created_by_id: null,
          organization_id: org,
          preset_id: null,
        })
        .execute();
      return id;
    },
    async close() {
      await db.destroy();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
