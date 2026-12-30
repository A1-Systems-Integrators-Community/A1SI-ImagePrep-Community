// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies in tests are untyped JSON */
// The composition end to end: a real app on a temp data folder, its real queue, and the real `pipeline`
// worker bundle in a confined child. An upload queues `images.score_image`; the supervisor runs it; the child scores
// the file the host staged; the score lands on the image row. The sync score route uses the same worker.
import { rmSync, mkdirSync, copyFileSync, realpathSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  composeApp,
  createWorkerRunIn,
  workerTempRoot,
  type AppConfig,
  type EngineApp,
} from '../src/index.js';
import { buildUploadWorker, LAUNCH, MAIN, SECRETS, cleanup, tempDir } from './helpers.js';
import { limit } from '../../../test/machine.mjs';

const engineRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const nodeModules = path.join(engineRoot, 'node_modules');
const cache = path.join(nodeModules, '.cache', `imageprep-compose-test-${process.pid}`);
const distDir = path.join(cache, 'dist');
const HOST = '127.0.0.1:5000';

let app: EngineApp;
let server: http.Server;
let port: number;
let token: string;
let dataDir: string;
const logs: string[] = [];

function call(
  method: string,
  url: string,
  body?: Buffer | object,
  headers: Record<string, string> = {},
) {
  const payload =
    body === undefined
      ? undefined
      : Buffer.isBuffer(body)
        ? body
        : Buffer.from(JSON.stringify(body));
  return new Promise<{ status: number; json: any }>((resolve, reject) => {
    const request = http.request(
      {
        port,
        host: '127.0.0.1',
        method,
        path: url,
        headers: {
          host: HOST,
          'x-imageprep-launch-token': LAUNCH,
          ...(token ? { authorization: `Bearer ${token}`, 'x-organization-id': '1' } : {}),
          ...(payload && !Buffer.isBuffer(body) ? { 'content-type': 'application/json' } : {}),
          ...(payload ? { 'content-length': String(payload.length) } : {}),
          ...headers,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (c: Buffer) => chunks.push(c));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: response.statusCode ?? 0,
            json: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text,
          });
        });
      },
    );
    request.on('error', reject);
    request.end(payload);
  });
}

// Composing the app opens and migrates the database, starts the queue and the hasher's worker: 0.3 s on a healthy runner,
// but the default 10 s hook limit was hit on a Windows runner that was also running Vitest's other worker.
beforeAll(async () => {
  await build({
    entryPoints: {
      'sidecar-pipeline': path.join(engineRoot, 'packages/sidecar/src/worker/pipeline.ts'),
    },
    outdir: path.join(distDir, 'workers'),
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['sharp', 'onnxruntime-node', 'better-sqlite3'],
    banner: {
      js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
    logLevel: 'silent',
  });
  await buildUploadWorker(distDir);
  mkdirSync(path.join(distDir, 'assets'), { recursive: true });
  copyFileSync(
    path.join(engineRoot, 'packages/pixels/assets/DejaVuSans.ttf'),
    path.join(distDir, 'assets', 'DejaVuSans.ttf'),
  );
  dataDir = tempDir();
  const config: AppConfig = {
    launchToken: LAUNCH,
    mainToken: MAIN,
    allowedOrigin: 'app://imageprep',
    host: HOST,
    dataDir,
    installDir: path.join(dataDir, 'shared'),
    secrets: SECRETS,
    env: 'desktop',
    log: (line) => logs.push(line),
  };
  app = await composeApp(config, { distDir, nodeModules });
  server = http.createServer(app.listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port;
  const setup = await call('POST', '/api/v1/local/setup/', { password_protected: false });
  token = setup.json.session.token;
}, limit(60_000));

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await app.close();
  rmSync(cache, { recursive: true, force: true });
  cleanup();
});

async function photoJpeg(): Promise<Buffer> {
  const raw = Buffer.alloc(160 * 120 * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 7 + (i >> 5)) & 255;
  return sharp(raw, { raw: { width: 160, height: 120, channels: 3 } })
    .jpeg({ quality: 88 })
    .toBuffer();
}

/** Brings a picture in as the shell does, by its path; its id. */
async function bring(name: string, data: Buffer): Promise<string> {
  const file = path.join(tempDir(), name);
  writeFileSync(file, data);
  const body = { paths: [file] };
  const made = await call('POST', '/api/v1/images/import/', body, {
    'x-imageprep-main-token': MAIN,
  });
  expect(made.json.results?.[0].status, JSON.stringify(made.json)).toBe('ok');
  return made.json.results[0].id as string;
}

describe('the composed app', () => {
  it('serves the jobs routes, with the system presets seeded at start', async () => {
    const presets = await call('GET', '/api/v1/presets/?category=all');
    expect(presets.status).toBe(200);
    // the engine's own 74 (`compose-alone.test.ts`) and what a module offers
    expect(presets.json.length).toBeGreaterThanOrEqual(74);
    expect((await call('GET', '/api/v1/batches/')).json.results).toEqual([]);
    expect((await call('GET', '/api/v1/platform-presets/')).json.length).toBe(71);
  });

  it(
    'runs a queued score in a worker child, and the sync score route uses the same worker',
    async () => {
      const id = await bring('p.jpg', await photoJpeg());
      // the import queued the score; the supervisor runs it in a `pipeline` worker and the score lands on the row
      let image = (await call('GET', `/api/v1/images/${id}/`)).json;
      for (let i = 0; i < 600 && image.ai_detection_score === null; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        image = (await call('GET', `/api/v1/images/${id}/`)).json;
      }
      expect(image.ai_detection_score).toBeGreaterThanOrEqual(0);
      expect(image.ai_detection_engine).toMatch(/^heuristic/);
      const sync = await call('POST', `/api/v1/images/${id}/score/`);
      expect(sync.status).toBe(200);
      expect(sync.json.score).toBe(image.ai_detection_score);
    },
    limit(60_000),
  );

  it('creates a job: the row is pending and process_batch is queued on a queue the supervisor serves', async () => {
    const list = await call('GET', '/api/v1/images/');
    const imageId = list.json.results[0].id;
    const job = await call('POST', '/api/v1/jobs/', {
      image_ids: [imageId],
      output_format: 'png',
      quality: 90,
    });
    expect(job.status).toBe(201);
    expect(job.json.status).toBe('pending');
    expect((await call('GET', `/api/v1/jobs/${job.json.id}/`)).json.id).toBe(job.json.id);
    const cancelled = await call('POST', `/api/v1/jobs/${job.json.id}/cancel/`);
    expect(cancelled.json.status).toBe('cancelled');
  });

  it(
    'makes worker folders under workerTempRoot(dataDir) and starts the worker with the engine fontconfig',
    async () => {
      const { runIn } = createWorkerRunIn(dataDir, distDir, () => undefined, nodeModules);
      let seen = '';
      await runIn(
        'pipeline',
        { op: 'score', input: 'input.bin' },
        {
          deadlineMs: limit(30_000),
          memoryBytes: 2 ** 31,
          inputs: [{ name: 'input.bin', data: await photoJpeg() }],
          collect: (file) => void (seen = file('input.bin')),
        },
      );
      expect(seen.startsWith(realpathSync(workerTempRoot(dataDir)) + path.sep)).toBe(true);
      expect(path.basename(path.dirname(seen))).toMatch(/^imageprep-worker-/);
    },
    limit(60_000),
  );

  it('leaves no worker folder behind', async () => {
    const { readdirSync, existsSync } = await import('node:fs');
    const tmp = path.join(dataDir, 'tmp');
    const left = existsSync(tmp)
      ? readdirSync(tmp).filter((n) => n.startsWith('imageprep-worker-'))
      : [];
    expect(left).toEqual([]);
  });
});
