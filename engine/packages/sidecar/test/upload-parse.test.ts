// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The upload's two parse refusals through the composed app: a parser that hangs or dies
// is an answer of the upload route, nothing is stored, and the next upload is taken. The parser is a stand-in that
// misbehaves when the file says so; the real one is `exif-upload.test.ts`'s. Without any worker bundle an upload is
// refused too: the app's process never reads the file instead.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { connectServer, type ApiClient } from '@imageprep/testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { composeApp, type EngineApp } from '../src/index.js';
import { LAUNCH, MAIN, SECRETS, buildUploadWorker, cleanup, tempDir } from './helpers.js';
import { limit } from '../../../test/machine.mjs';

interface Running {
  client: ApiClient;
  logs: string[];
  close(): Promise<void>;
}

async function start(distDir: string): Promise<Running> {
  let handler: EngineApp['listener'] = (_req, res) => res.end();
  const server: Server = createServer((req, res) => handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const logs: string[] = [];
  const app = await composeApp(
    {
      launchToken: LAUNCH,
      mainToken: MAIN,
      allowedOrigin: 'app://imageprep',
      host: `127.0.0.1:${port}`,
      dataDir: tempDir(),
      installDir: path.join(tempDir(), 'shared'),
      secrets: SECRETS,
      env: 'desktop',
      log: (line) => logs.push(line),
    },
    { distDir },
  );
  handler = app.listener;
  const client = connectServer(`http://127.0.0.1:${port}`, LAUNCH, MAIN);
  await client.signIn();
  return {
    client,
    logs,
    close: async () => {
      await app.close();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** A JPEG's magic bytes (what the route checks itself) and a marker the stand-in parser acts on. */
const file = (marker: string) => Buffer.from(`\xff\xd8\xff\xe0${marker}`, 'latin1');

const bring = async ({ client }: Running, marker: string) =>
  (await client.bring('p.jpg', file(marker))).body.code;
const stored = async ({ client }: Running) =>
  (
    (await client.request({ method: 'GET', path: '/api/v1/images/', auth: 'org' })).json() as {
      results: unknown[];
    }
  ).results;

let app: Running;

beforeAll(async () => {
  const distDir = path.join(tempDir(), 'dist');
  await buildUploadWorker(distDir, 'packages/tasks/test/fixtures/misbehaving-upload.ts');
  app = await start(distDir);
}, limit(60_000));
afterAll(async () => {
  await app.close();
  cleanup();
});

describe('a picture whose parse does not answer', () => {
  it('is refused parse_budget after 5 s, and stores nothing', async () => {
    expect(await bring(app, 'HOSTILE-HANG')).toBe('parse_budget');
    expect(await stored(app)).toEqual([]);
    expect(app.logs.join('\n')).toContain('parse_budget');
  });

  it('is refused parse_failed when the worker dies, and stores nothing', async () => {
    expect(await bring(app, 'HOSTILE-DIE')).toBe('parse_failed');
    expect(await stored(app)).toEqual([]);
  });

  it('is refused parse_failed with no worker bundle: the file is never read in this process', async () => {
    const bare = await start(path.join(tempDir(), 'dist'));
    try {
      expect(await bring(bare, 'anything')).toBe('parse_failed');
      expect(await stored(bare)).toEqual([]);
    } finally {
      await bare.close();
    }
  });
});
