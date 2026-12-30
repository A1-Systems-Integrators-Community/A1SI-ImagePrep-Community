// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

import { createHash } from 'node:crypto';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { makeEngineConfig, type Clock, type EngineConfig, type JobsApi } from '@imageprep/contract';
import { createAuth, type PasswordHasher } from '@imageprep/auth';
import { migrate, openDatabase } from '@imageprep/db';
import {
  createApp,
  makeLaunch,
  type AppOptions,
  type Deps,
  type RouteModule,
} from '../src/index.js';

export const HOST = '127.0.0.1:5000';
export const ORIGIN = 'app://imageprep';
export const LAUNCH_TOKEN = 'L'.repeat(43);
export const MAIN_TOKEN = 'M'.repeat(43);

/** Cheap, so the suite is fast; the real Argon2id has its own test in `auth`. */
export const fastHasher: PasswordHasher = {
  hash: async (s) => `$argon2id$fake$${createHash('sha256').update(s).digest('hex')}`,
  verify: async (h, s) => h === `$argon2id$fake$${createHash('sha256').update(s).digest('hex')}`,
};

export class TestClock implements Clock {
  constructor(public time = new Date('2026-12-09T12:00:00.000Z')) {}
  now = () => new Date(this.time);
  advance = (ms: number) => (this.time = new Date(this.time.getTime() + ms));
}

/** A queue no test here reaches: every call fails. */
export function unusedJobs(): JobsApi {
  const unused = (): never => {
    throw new Error('the queue is not used here');
  };
  return { defineTask: unused, enqueue: unused, enqueueGroup: unused, cancel: unused };
}

export async function makeApp(
  options: {
    routes?: RouteModule[];
    env?: EngineConfig['env'];
    mainToken?: string;
    dataDir?: string;
    /** Real hashing, for the one test that proves it stays off the event loop. */
    hasher?: PasswordHasher;
    drain?: AppOptions['drain'];
  } = {},
) {
  const db = await openDatabase({ path: ':memory:' });
  migrate(db);
  const clock = new TestClock();
  const lines: string[] = [];
  const config: EngineConfig = makeEngineConfig({
    env: options.env ?? 'desktop',
    dataDir: options.dataDir ?? '/nowhere',
    installDir: '/nowhere/shared',
    secrets: { secretKey: 'k'.repeat(40) },
    secretsInFile: false,
    gitSha: 'abc123',
  });
  const deps: Deps = {
    db,
    auth: createAuth({ db, hasher: options.hasher ?? fastHasher, clock }),
    jobs: unusedJobs(),
    clock,
    config,
    log: (line) => lines.push(line),
  };
  const launch = makeLaunch({
    token: LAUNCH_TOKEN,
    hosts: [HOST],
    origins: [ORIGIN],
    mainToken: options.mainToken ?? MAIN_TOKEN,
  });
  const app = await createApp({ deps, launch, routes: options.routes, drain: options.drain });
  return { app, deps, db, clock, lines, launch };
}

export type Api = Awaited<ReturnType<typeof makeApp>>;

/** A request that passes the gate unless `headers` take something away (set a header to undefined to drop it). */
export function call(app: FastifyInstance, options: InjectOptions & { token?: string | null }) {
  const { token = LAUNCH_TOKEN, headers, ...rest } = options;
  const merged: Record<string, string | undefined> = {
    host: HOST,
    'x-imageprep-launch-token': token ?? undefined,
    ...(headers as Record<string, string | undefined>),
  };
  for (const key of Object.keys(merged)) if (merged[key] === undefined) delete merged[key];
  return app.inject({ ...rest, headers: merged as Record<string, string> });
}

export const json = (response: { body: string }) => JSON.parse(response.body);

export async function signIn(
  api: Api,
  body: Record<string, unknown> = { password_protected: false },
) {
  const response = await call(api.app, {
    method: 'POST',
    url: '/api/v1/local/setup/',
    payload: body,
  });
  const data = json(response);
  return {
    token: data.session.token as string,
    data,
    auth: { authorization: `Bearer ${data.session.token}` },
  };
}
