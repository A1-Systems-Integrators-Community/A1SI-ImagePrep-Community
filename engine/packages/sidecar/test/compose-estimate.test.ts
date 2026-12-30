// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies in tests are untyped JSON */
// `GET /jobs/estimate/` through the composition: the upscale package's figures for this machine,
// the calibration queued once, and what the estimate says once that measurement ended without a usable model
// (over the real app).
import { rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { composeApp, type AppConfig, type EngineApp } from '../src/index.js';
import { LAUNCH, MAIN, SECRETS, cleanup, tempDir } from './helpers.js';
import { limit } from '../../../test/machine.mjs';

const HOST = '127.0.0.1:5000';
let app: EngineApp;
let server: http.Server;
let port: number;
let token = '';
let dataDir: string;

function get(url: string, method = 'GET') {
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
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}`, 'x-organization-id': '1' } : {}),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (c: Buffer) => chunks.push(c));
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: response.statusCode ?? 0, json: text ? JSON.parse(text) : null });
        });
      },
    );
    request.on('error', reject);
    request.end(method === 'POST' ? JSON.stringify({ password_protected: false }) : undefined);
  });
}

// Composing the app opens and migrates the database, starts the queue and the hasher's worker: 0.3 s on a healthy runner,
// but the default 10 s hook limit was hit on a Windows runner that was also running Vitest's other worker.
beforeAll(async () => {
  dataDir = tempDir();
  const model = path.join(dataDir, 'model.onnx');
  writeFileSync(model, 'a stand-in: the estimate only asks whether the file is there');
  const config: AppConfig = {
    launchToken: LAUNCH,
    mainToken: MAIN,
    allowedOrigin: 'app://imageprep',
    host: HOST,
    dataDir,
    installDir: path.join(dataDir, 'shared'),
    secrets: SECRETS,
    env: 'desktop',
    log: () => undefined,
  };
  // no worker bundle: the model "exists", but a measurement cannot run, which is the failed-calibration case
  app = await composeApp(config, { distDir: path.join(dataDir, 'dist'), modelFile: model });
  server = http.createServer(app.listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port;
  token = (await get('/api/v1/local/setup/', 'POST')).json.session.token;
}, limit(60_000));

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await app.close();
  rmSync(dataDir, { recursive: true, force: true });
  cleanup();
});

describe('GET /jobs/estimate/ over the composed app', () => {
  it("answers the upscale package's figures, and queues the calibration once while the figure is the default", async () => {
    const first = await get('/api/v1/jobs/estimate/?width=1024&height=1024&scale=4');
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({
      is_estimate: true,
      backend: 'realesrgan',
      calibrated: false,
      calibrating: true,
      input_width: 1024,
      output_width: 4096,
      tiles: expect.any(Number),
    });
    const again = await get('/api/v1/jobs/estimate/?width=1024&height=1024&scale=4');
    expect(again.json.calibrating).toBe(true);
    const rows = await new Promise<number>((resolve) => {
      // the queue's own table, read through the API-less path: count by the app's database file
      import('node:sqlite').then(({ DatabaseSync }) => {
        const db = new DatabaseSync(path.join(dataDir, 'imageprep.sqlite3'), { readOnly: true });
        const row = db
          .prepare(
            "select count(*) as n from taskqueue_queuedtask where name = 'processing.calibrate_upscale'",
          )
          .get() as { n: number };
        db.close();
        resolve(row.n);
      });
    });
    expect(rows).toBe(1);
  });

  it(
    'once the measurement has ended without a model, the estimate says Lanczos with model_failed',
    async () => {
      let body = (await get('/api/v1/jobs/estimate/?width=512&height=512&scale=2')).json;
      for (let i = 0; i < 100 && body.backend === 'realesrgan'; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        body = (await get('/api/v1/jobs/estimate/?width=512&height=512&scale=2')).json;
      }
      expect(body).toMatchObject({
        backend: 'lanczos',
        reason_code: 'model_failed',
        calibrating: false,
        calibrated: true,
      });
    },
    limit(30_000),
  );

  it('keeps the refusals: a size, a scale and an output past the limits', async () => {
    expect((await get('/api/v1/jobs/estimate/?width=0&height=5&scale=2')).json.code).toBe(
      'invalid_size',
    );
    expect((await get('/api/v1/jobs/estimate/?width=5&height=5&scale=5')).json.code).toBe(
      'unsupported_scale',
    );
    const big = await get('/api/v1/jobs/estimate/?width=9000&height=9000&scale=4');
    expect([big.status, big.json.code]).toEqual([400, 'output_too_large']);
  });
});
