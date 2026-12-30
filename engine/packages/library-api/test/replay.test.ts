// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The library's share of the recorded traces, replayed against the real engine app (createEngineApp with the
// library routes). Steps that belong to other packages (batches, jobs) are left out by name.
import http from 'node:http';
import path from 'node:path';
import { MIGRATIONS } from '@imageprep/db';
import { createEngineApp } from '@imageprep/http';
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
import { headerProbe, libraryRoutes } from '../src/index.js';
import { idleJobs } from './helpers.js';
import { limit } from '../../../test/machine.mjs';

const root = path.resolve(import.meta.dirname, '../../../conformance');

/** Steps of each trace that need routes outside this package. */
const OTHER_PACKAGES: Record<string, string[]> = {
  formats: [],
  library: [
    'create a batch',
    'add the image to the batch',
    'add an unknown image',
    'the batch images',
    'an unknown batch',
    'the image is in one batch',
    'delete the batch',
  ],
  'library-refusals': [],
  'library-names': [],
  downloads: [
    'create a batch',
    'add both',
    'process the batch',
    'wait for the job',
    'the job ZIP',
    'the batch ZIP',
    'download variants',
  ],
};

const factory: EngineFactory = async (options) => {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const app = await createEngineApp(
    {
      launchToken: options.launchToken,
      mainToken: options.mainToken,
      allowedOrigin: 'http://localhost:3004',
      host: `127.0.0.1:${port}`,
      dataDir: options.dataDir,
      installDir: path.join(options.dataDir, 'shared'),
      secrets: { SECRET_KEY: 's'.repeat(48) },
      env: options.start,
      log: () => undefined,
    },
    {
      migrations: MIGRATIONS,
      jobs: idleJobs,
      routes: [
        async (app, deps) => {
          const files = createLibrary({ root: path.join(deps.config.dataDir, 'library') });
          await files.start();
          await libraryRoutes({ files, probe: headerProbe })(app, deps);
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

describe('the library routes replay the recorded traces', () => {
  for (const name of Object.keys(OTHER_PACKAGES)) {
    it(
      `${name}: every library step equals the recorded response`,
      async () => {
        const full = loadTrace(root, name);
        const skip = new Set(OTHER_PACKAGES[name]);
        const trace: Trace = { ...full, steps: full.steps.filter((s) => !skip.has(s.name)) };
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
      limit(60_000),
    );
  }

  it('every accepted.json entry for these traces still covers a difference', () => {
    const mine = accepted.filter(
      (a) => a.trace !== undefined && Object.keys(OTHER_PACKAGES).includes(a.trace),
    );
    expect(staleAccepted(reports, mine)).toEqual([]);
  });
});
