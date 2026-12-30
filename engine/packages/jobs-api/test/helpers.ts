// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The jobs-api test app: a whole engine app on a temp data folder with the library and jobs routes and a real queue
// (its supervisor not started: tests run tasks with `jobs.runPending()` when they need to), signed in as the one
// local account (user 1, organization 1).
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { makeEngineConfig, type Clock, type EngineConfig } from '@imageprep/contract';
import { createAuth, type PasswordHasher } from '@imageprep/auth';
import { migrate, openDatabase, toDbDate, type Db } from '@imageprep/db';
import { createApp, makeLaunch, type Deps } from '@imageprep/http';
import { createJobs, type Jobs } from '@imageprep/jobs';
import { headerProbe, libraryRoutes } from '@imageprep/library-api';
import { createLibrary } from '@imageprep/storage';
import { jobsRoutes, type JobsApiOptions, type OptionPart } from '../src/index.js';
import { STAMP_MIGRATIONS } from './stamp.js';

export const HOST = '127.0.0.1:5000';
export const LAUNCH_TOKEN = 'L'.repeat(43);
export const ORIGIN = 'app://imageprep';
export const MAIN_TOKEN = 'M'.repeat(43);

const fastHasher: PasswordHasher = {
  hash: async (s) => `$argon2id$fake$${createHash('sha256').update(s).digest('hex')}`,
  verify: async (h, s) => h === `$argon2id$fake$${createHash('sha256').update(s).digest('hex')}`,
};

export class TestClock implements Clock {
  time = new Date('2026-12-09T12:00:00.000Z');
  now = () => new Date(this.time);
}

type Call = InjectOptions & { session?: boolean; org?: string | null };

export interface TestApi {
  app: Awaited<ReturnType<typeof createApp>>;
  deps: Deps;
  db: Db;
  jobs: Jobs;
  dir: string;
  lib: ReturnType<typeof createLibrary>;
  lines: string[];
  close(): Promise<void>;
  call(options: Call): Promise<LightMyRequestResponse>;
  json<T = Record<string, unknown>>(options: Call): Promise<{ status: number; body: T }>;
}

/** `options` are the made-up module's (`stamp.ts`), whose columns the database then has; default: no module. */
export async function makeJobsApp(
  options: { options?: readonly OptionPart[]; api?: Partial<JobsApiOptions> } = {},
): Promise<TestApi> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'imageprep-jobs-'));
  const db = await openDatabase({ path: ':memory:' });
  migrate(db, options.options ? STAMP_MIGRATIONS : undefined);
  const lib = createLibrary({ root: path.join(dir, 'library') });
  await lib.start();
  const config: EngineConfig = makeEngineConfig({
    env: 'desktop',
    dataDir: dir,
    installDir: path.join(dir, 'shared'),
    secrets: { secretKey: 'k'.repeat(40) },
    secretsInFile: false,
    gitSha: 'abc123',
  });
  const lines: string[] = [];
  const clock = new TestClock();
  const jobs = createJobs({ db, schedules: {}, log: (l) => lines.push(l) });
  const deps: Deps = {
    db,
    auth: createAuth({ db, hasher: fastHasher, clock }),
    jobs,
    clock,
    config,
    log: (l) => lines.push(l),
  };
  const app = await createApp({
    deps,
    launch: makeLaunch({
      token: LAUNCH_TOKEN,
      hosts: [HOST],
      origins: [ORIGIN],
      mainToken: MAIN_TOKEN,
    }),
    routes: [
      libraryRoutes({ files: lib, probe: headerProbe }),
      jobsRoutes({
        jobs,
        files: lib,
        probe: headerProbe,
        options: options.options,
        ...options.api,
      }),
    ],
  });
  const setup = await app.inject({
    method: 'POST',
    url: '/api/v1/local/setup/',
    payload: { password_protected: false },
    headers: { host: HOST, 'x-imageprep-launch-token': LAUNCH_TOKEN },
  });
  const token = JSON.parse(setup.body).session.token as string;
  const call: TestApi['call'] = ({ session = true, org = '1', headers: extra, ...rest }) => {
    const merged: Record<string, string> = { host: HOST, 'x-imageprep-launch-token': LAUNCH_TOKEN };
    if (session) merged.authorization = `Bearer ${token}`;
    if (session && org !== null) merged['x-organization-id'] = org;
    Object.assign(merged, (extra as Record<string, string>) ?? {});
    return app.inject({ ...rest, headers: merged });
  };
  return {
    app,
    deps,
    db,
    jobs,
    dir,
    lib,
    lines,
    call,
    async json(o) {
      const r = await call(o);
      return { status: r.statusCode, body: r.body ? JSON.parse(r.body) : ({} as never) };
    },
    async close() {
      await app.close();
      await db.destroy();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export const hex = (): string => randomUUID().replaceAll('-', '');
/** The API form of a 32-hex id. */
export const dashed = (h: string): string =>
  `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;

let tick = 0;
/** A distinct, increasing database time (rows inserted in a test sort as inserted). */
export function dbTime(): string {
  tick += 1;
  return toDbDate(new Date(Date.UTC(2026, 11, 1) + tick * 1000));
}

/** A second organization (id 2) with no member: its rows must never show to organization 1. */
export async function otherOrg(db: Db): Promise<number> {
  const row = await db
    .insertInto('accounts_organization')
    .values({ name: 'Other', slug: `other-${hex()}`, is_active: 1, created_at: dbTime() })
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

/** An image row (and, with `data`, its file in the library) of organization `org`; returns its 32-hex id. */
export async function insertImage(
  api: TestApi,
  fields: {
    org?: number;
    filename?: string;
    data?: Buffer;
    isDeleted?: boolean;
    createdAt?: string;
  } = {},
): Promise<string> {
  const id = hex();
  const org = fields.org ?? 1;
  const filename = fields.filename ?? `${id.slice(0, 6)}.png`;
  const key = `${org}/${id}/${filename}`;
  const data = fields.data ?? png();
  await api.lib.put(key, data);
  await api.db
    .insertInto('images_image')
    .values({
      id,
      file: key,
      filename,
      content_type: 'image/png',
      file_size: data.length,
      content_hash: createHash('sha256').update(data).digest('hex'),
      width: 40,
      height: 30,
      ai_detection_score: null,
      ai_detection_engine: '',
      ai_score_updated_at: null,
      ai_score_details: '[]',
      exif_data: '{}',
      notes: '',
      is_deleted: fields.isDeleted ? 1 : 0,
      deleted_at: null,
      created_at: fields.createdAt ?? dbTime(),
      folder_id: null,
      organization_id: org,
      uploaded_by_id: org === 1 ? 1 : null,
    })
    .execute();
  return id;
}

/** A valid PNG of the given size (one colour). */
export function png(
  color: [number, number, number] = [255, 0, 0],
  width = 40,
  height = 30,
): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(8 + data.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.concat([
    Buffer.from([0]),
    Buffer.from(Array.from({ length: width }, () => color).flat()),
  ]);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
