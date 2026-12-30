// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// This package's share of the recorded traces, replayed against the real engine app (library and jobs routes,
// a real queue that is NOT started). A step that needs an image job to FINISH (waiting for it, its outputs, its ZIP,
// its history) needs the task bodies and a started queue: those are left out by name below (this app's queue is not
// started) and replayed whole by `sidecar/test/compose-process.test.ts`, against the composed app with the real workers.
import http from 'node:http';
import path from 'node:path';
import { MIGRATIONS } from '@imageprep/db';
import { createEngineApp } from '@imageprep/http';
import { createJobs, type Jobs } from '@imageprep/jobs';
import { headerProbe, libraryRoutes } from '@imageprep/library-api';
import { createLibrary } from '@imageprep/storage';
import {
  bootServer,
  formatReport,
  goldenSource,
  loadAccepted,
  loadTrace,
  replayTrace,
  staleAccepted,
  type EngineFactory,
  type ReplayReport,
  type Trace,
} from '@imageprep/testkit';
import { describe, expect, it } from 'vitest';
import { createPresetPort, jobsRoutes } from '../src/index.js';
import { limit } from '../../../test/machine.mjs';

const root = path.resolve(import.meta.dirname, '../../../conformance');

const FLOWS = [
  'flip',
  'rotate 90',
  'resize to 320 wide',
  'crop to 1:1',
  'brightness and contrast',
  'to WebP',
  'to JPEG',
];

/** Steps left out of each trace, by name: they need a finished image job or the sync scorer's worker. */
const NEEDS_TASK_BODIES: Record<string, string[]> = {
  jobs: [
    ...FLOWS.flatMap((f) => [`${f}: wait`, `${f}: outputs`]),
    ...FLOWS.slice(0, 5).map((f) => `${f}: the file`),
    'the job',
    'the image history',
    'score the image',
    'cancel a finished job',
  ],
  presets: ['wait for the job', 'the job keeps its snapshot'],
  downloads: ['wait for the job', 'the job ZIP', 'the batch ZIP', 'download variants'],
  library: [],
};

const factory: EngineFactory = async (options) => {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const presetPort = createPresetPort();
  const app = await createEngineApp(
    {
      launchToken: options.launchToken,
      mainToken: options.mainToken,
      allowedOrigin: 'http://localhost:3004',
      host: `127.0.0.1:${port}`,
      dataDir: options.dataDir,
      installDir: path.join(options.dataDir, 'shared'),
      secrets: { SECRET_KEY: 's'.repeat(48) },
      env: 'development',
      log: () => undefined,
    },
    {
      migrations: MIGRATIONS,
      jobs: (db) => createJobs({ db, schedules: {} }),
      routes: [
        async (server, deps) => {
          const files = createLibrary({ root: path.join(deps.config.dataDir, 'library') });
          await files.start();
          await libraryRoutes({ files, probe: headerProbe, presets: presetPort.port })(
            server,
            deps,
          );
          await jobsRoutes({ jobs: deps.jobs as Jobs, files, probe: headerProbe, presetPort })(
            server,
            deps,
          );
        },
      ],
    },
  );
  server.on('request', app.listener);
  return {
    port,
    close: async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      await app.close();
    },
  };
};

const accepted = loadAccepted(root).accepted;
const reports: ReplayReport[] = [];

describe('the jobs routes replay the recorded traces', () => {
  for (const name of Object.keys(NEEDS_TASK_BODIES)) {
    it(
      `${name}: every step this package answers equals the recorded response`,
      async () => {
        const full = loadTrace(root, name);
        const skip = new Set(NEEDS_TASK_BODIES[name]);
        const trace: Trace = { ...full, steps: full.steps.filter((s) => !skip.has(s.name)) };
        expect(trace.steps.length).toBeGreaterThan(0);
        const server = await bootServer({ factory, start: trace.start });
        try {
          const report = await replayTrace(
            trace,
            {
              client: server.client(),
              root,
              origins: [server.baseUrl, `http://localhost:${server.port}`],
            },
            goldenSource(root),
            accepted,
          );
          reports.push(report);
          expect(formatReport(report), formatReport(report)).toMatch(/: PASS/);
        } finally {
          await server.close();
        }
      },
      limit(90_000),
    );
  }

  it('every step named as left out is a step of its trace', () => {
    for (const [name, steps] of Object.entries(NEEDS_TASK_BODIES)) {
      const known = new Set(loadTrace(root, name).steps.map((s) => s.name));
      expect(
        steps.filter((s) => !known.has(s)),
        name,
      ).toEqual([]);
    }
  });

  it('every accepted.json entry for these traces still covers a difference', () => {
    const mine = accepted.filter(
      (a) => a.trace !== undefined && ['jobs', 'presets'].includes(a.trace),
    );
    expect(staleAccepted(reports, mine)).toEqual([]);
  });
});
