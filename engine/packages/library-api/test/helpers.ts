// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { makeEngineConfig, type JobsApi, type Clock, type EngineConfig } from '@imageprep/contract';
import { createAuth, type PasswordHasher } from '@imageprep/auth';
import { migrate, openDatabase } from '@imageprep/db';
import { createApp, makeLaunch, type Deps } from '@imageprep/http';
import { createLibrary } from '@imageprep/storage';
import {
  headerProbe,
  libraryRoutes,
  type LibraryApiOptions,
  type LibraryPart,
} from '../src/index.js';
import { SKETCH_MIGRATIONS } from './sketch.js';

export const HOST = '127.0.0.1:5000';
export const ORIGIN = 'app://imageprep';
export const LAUNCH_TOKEN = 'L'.repeat(43);
export const MAIN_TOKEN = 'M'.repeat(43);

const fastHasher: PasswordHasher = {
  hash: async (s) => `$argon2id$fake$${createHash('sha256').update(s).digest('hex')}`,
  verify: async (h, s) => h === `$argon2id$fake$${createHash('sha256').update(s).digest('hex')}`,
};

/** A queue that takes a task and runs nothing; a test that reads what was queued replaces `enqueue`. */
export function idleJobs(): JobsApi {
  const unused = (): never => {
    throw new Error('the library routes only queue tasks');
  };
  return {
    defineTask: unused,
    enqueue: () => Promise.resolve('1'),
    enqueueGroup: unused,
    cancel: unused,
  };
}

class TestClock implements Clock {
  time = new Date('2026-12-09T12:00:00.000Z');
  now = () => new Date(this.time);
}

export interface TestApi {
  app: Awaited<ReturnType<typeof createApp>>;
  deps: Deps;
  dir: string;
  lib: ReturnType<typeof createLibrary>;
  lines: string[];
  headers: Record<string, string>;
  close(): Promise<void>;
  call(
    options: InjectOptions & { main?: boolean | string; session?: boolean },
  ): Promise<LightMyRequestResponse>;
  json<T = Record<string, unknown>>(
    options: InjectOptions & { main?: boolean | string; session?: boolean },
  ): Promise<{ status: number; body: T }>;
}

/** A whole engine app on a temp data folder with the library routes, signed in. */
export async function makeLibraryApp(
  options: {
    /** What the made-up module of `sketch.ts` adds, with its tables; default: no module. */
    parts?: readonly LibraryPart[];
    api?: Partial<LibraryApiOptions>;
    /** The data folder, as the shell names a profile's (removed at the end); default: a new one. */
    dir?: string;
  } = {},
): Promise<TestApi> {
  const dir = options.dir ?? (await mkdtemp(path.join(os.tmpdir(), 'imageprep-lib-')));
  const db = await openDatabase({ path: ':memory:' });
  migrate(db, options.parts ? SKETCH_MIGRATIONS : undefined);
  const lib = createLibrary({ root: path.join(dir, 'library') });
  await lib.start();
  const config: EngineConfig = makeEngineConfig({
    env: 'desktop',
    dataDir: dir,
    installDir: `${dir}-shared`,
    secrets: { secretKey: 'k'.repeat(40) },
    secretsInFile: false,
    gitSha: 'abc123',
  });
  const lines: string[] = [];
  const deps: Deps = {
    db,
    auth: createAuth({ db, hasher: fastHasher, clock: new TestClock() }),
    jobs: idleJobs(),
    clock: new TestClock(),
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
      libraryRoutes({ files: lib, probe: headerProbe, parts: options.parts, ...options.api }),
    ],
  });
  const setup = await app.inject({
    method: 'POST',
    url: '/api/v1/local/setup/',
    payload: { password_protected: false },
    headers: { host: HOST, 'x-imageprep-launch-token': LAUNCH_TOKEN },
  });
  const token = JSON.parse(setup.body).session.token as string;
  const headers = { authorization: `Bearer ${token}`, 'x-organization-id': '1' };
  const call: TestApi['call'] = ({ main, session = true, headers: extra, ...rest }) => {
    const merged: Record<string, string> = {
      host: HOST,
      'x-imageprep-launch-token': LAUNCH_TOKEN,
      ...(session ? headers : {}),
      ...((extra as Record<string, string>) ?? {}),
    };
    if (main) merged['x-imageprep-main-token'] = typeof main === 'string' ? main : MAIN_TOKEN;
    return app.inject({ ...rest, headers: merged });
  };
  return {
    app,
    deps,
    dir,
    lib,
    lines,
    headers,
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

export const sha256 = (data: Buffer | string): string =>
  createHash('sha256').update(data).digest('hex');

export async function writeTemp(dir: string, name: string, data: Buffer | string): Promise<string> {
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, name);
  await writeFile(target, data);
  return target;
}
