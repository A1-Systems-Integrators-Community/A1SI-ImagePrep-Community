// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The gated replay: the recorded traces against the real engine app (`createEngineApp` of @imageprep/http),
// in this process, so a regression in a route that already matches them fails CI. The traces listed here pass
// (modulo `accepted.json`); `replay --target ts` in ci-engine.yml stays informational for the rest. Add a trace to
// GATED in the PR that makes it pass.
import http from 'node:http';
import { rmSync, mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { composeApp } from '@imageprep/sidecar';
import {
  buildUploadWorker,
  bootServer,
  formatReport,
  goldenSource,
  loadAccepted,
  loadTrace,
  partHarnesses,
  replayTrace,
  stageParts,
  staleAccepted,
  forBuild,
  type EngineFactory,
  type ReplayReport,
} from '@imageprep/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { limit } from '../../test/machine.mjs';

const root = path.resolve(import.meta.dirname, '..');
// `import-paths` makes a symlink, a FIFO and an unreadable file, which Windows has not: POSIX only. The traces that need
// a finished image job are replayed by the report and by `sidecar/test/compose-process.test.ts`.
export const GATED = [
  'account',
  'account-codes',
  'gate',
  'queries',
  'refusal-codes',
  'formats',
  'library',
  'library-bundle',
  'library-names',
  'library-refusals',
  ...(await partHarnesses(root)).flatMap((part) => part.traces ?? []),
  ...(process.platform === 'win32' ? [] : ['import-paths']),
];

// an import is parsed in a worker, whose bundle a run from source does not have; a module of the build brings its own
const distDir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-replay-dist-'));
beforeAll(async () => {
  await buildUploadWorker(path.join(distDir, 'workers'));
  await stageParts(distDir, root);
}, limit(300_000));
afterAll(() => rmSync(distDir, { recursive: true, force: true }));

const factory: EngineFactory = async (options) => {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const app = await composeApp(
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
    { distDir },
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

describe('the engine app replays the recorded traces', () => {
  for (const name of GATED) {
    it(
      `${name}: every step equals the recorded response (modulo accepted.json)`,
      async () => {
        const trace = await forBuild(loadTrace(root, name), root);
        const server = await bootServer({ factory, start: trace.start });
        try {
          const report = await replayTrace(
            trace,
            {
              client: server.client(),
              root,
              dataDir: server.dataDir,
              origins: [server.baseUrl, `http://localhost:${server.port}`],
            },
            goldenSource(root),
            accepted,
          );
          reports.push(report);
          expect(report.steps).toHaveLength(trace.steps.length);
          expect(formatReport(report), formatReport(report)).toMatch(/: PASS/);
        } finally {
          await server.close();
        }
      },
      limit(60_000),
    );
  }

  it('every accepted.json entry for these traces still covers a difference', () => {
    expect(staleAccepted(reports, accepted)).toEqual([]);
  });
});
