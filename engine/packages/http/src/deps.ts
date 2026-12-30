// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What a route module receives, and the request fields the hooks fill in.
import type { FastifyInstance } from 'fastify';
import type { Clock, EngineConfig, JobsApi } from '@imageprep/contract';
import type { Db } from '@imageprep/db';
import type { Auth, Principal } from '@imageprep/auth';
import type { Launch } from './launch.js';

export interface Deps {
  db: Db;
  auth: Auth;
  jobs: JobsApi;
  clock: Clock;
  config: EngineConfig;
  /** One line per event; never a secret, a token, a `?sig=` value or a request's content. */
  log: (line: string) => void;
}

/** Every package that serves routes exports one of these (health and the account's are in this package). */
export type RouteModule = (app: FastifyInstance, deps: Deps) => void | Promise<void>;

export interface ActiveOrg {
  id: number;
  name: string;
  slug: string;
  role: 'owner' | 'admin' | 'member';
}

declare module 'fastify' {
  interface FastifyInstance {
    /** The gate's state: this launch's tokens, hosts and origins. */
    launch: Launch;
  }
  interface FastifyRequest {
    /** Set by `requireSession`. */
    principal: Principal | null;
    /** Set by `requireOrg`, and nowhere else. */
    org: ActiveOrg | null;
  }
}
