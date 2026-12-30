// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies in tests are untyped JSON */
// The task bodies in the composed app: the real queue, the real bundled `pipeline` and `upscale` workers in
// confined children, a job from creation to its outputs. Also the recorded traces whose steps need a finished
// image job (wait, outputs, ZIPs, history, the sync score), replayed whole. Red-eye removal runs the YuNet model the
// bundled worker finds in `assets/`.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildContract,
  bootServer,
  emptyTally,
  fuzzPass,
  operationName,
  operationsOf,
  formatReport,
  goldenSource,
  loadAccepted,
  loadTrace,
  replayTrace,
  partHarnesses,
  stageParts,
  forBuild,
  type EngineFactory,
  type FuzzPart,
} from '@imageprep/testkit';
import { composeApp, type AppConfig, type EngineApp } from '../src/index.js';
import { buildUploadWorker, LAUNCH, MAIN, SECRETS, cleanup, tempDir } from './helpers.js';
import { limit } from '../../../test/machine.mjs';

const engineRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const nodeModules = path.join(engineRoot, 'node_modules');
// Outside `node_modules`, which every `pipeline` worker may read: a file in `assets/` is readable only by its own grant.
// Under `engine/`, so the bundles still resolve the natives.
const cache = path.join(engineRoot, '.cache', `imageprep-process-test-${process.pid}`);
const distDir = path.join(cache, 'dist');
const root = path.resolve(engineRoot, 'conformance');
const HOST = '127.0.0.1:5000';

let app: EngineApp;
let server: http.Server;
let port: number;
let token = '';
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
  return new Promise<{ status: number; json: any; raw: Buffer }>((resolve, reject) => {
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
          const raw = Buffer.concat(chunks);
          const text = raw.toString('utf8');
          resolve({
            status: response.statusCode ?? 0,
            json: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text,
            raw,
          });
        });
      },
    );
    request.on('error', reject);
    request.end(payload);
  });
}

async function bundle(): Promise<void> {
  await build({
    entryPoints: {
      'sidecar-pipeline': path.join(engineRoot, 'packages/sidecar/src/worker/pipeline.ts'),
      'upscale-upscale': path.join(engineRoot, 'packages/upscale/src/worker/upscale.ts'),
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
  for (const [pkg, name] of [
    ['pixels', 'DejaVuSans.ttf'],
    ['cv', 'face_detection_yunet_2023mar.onnx'],
  ] as const) {
    copyFileSync(
      path.join(engineRoot, 'packages', pkg, 'assets', name),
      path.join(distDir, 'assets', name),
    );
  }
}

const config = (dataDir: string, port?: number): AppConfig => ({
  launchToken: LAUNCH,
  mainToken: MAIN,
  allowedOrigin: 'app://imageprep',
  host: port ? `127.0.0.1:${port}` : HOST,
  dataDir,
  installDir: path.join(dataDir, 'shared'),
  secrets: SECRETS,
  env: 'development',
  log: (line) => logs.push(line),
});

beforeAll(async () => {
  await bundle();
  await stageParts(distDir);
  app = await composeApp(config(tempDir()), { distDir, nodeModules, modelFile: null });
  server = http.createServer(app.listener);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port;
  const setup = await call('POST', '/api/v1/local/setup/', { password_protected: false });
  token = setup.json.session.token;
}, limit(300_000));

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

async function until<T>(
  read: () => Promise<T>,
  done: (v: T) => boolean,
  ms = limit(90_000),
): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

let imageId = '';
const runJob = async (options: Record<string, unknown>) => {
  const created = await call('POST', '/api/v1/jobs/', {
    image_ids: [imageId],
    quality: 90,
    ...options,
  });
  expect(created.status, JSON.stringify(created.json)).toBe(201);
  return until(
    async () => (await call('GET', `/api/v1/jobs/${created.json.id}/`)).json,
    (j) => !['pending', 'running'].includes(j.status),
  );
};

describe('the task bodies in the composed app, with the real confined workers', () => {
  it(
    'makes the three thumbnails of an upload',
    async () => {
      imageId = await bring('p.jpg', await photoJpeg());
      const image = await until(
        async () => (await call('GET', `/api/v1/images/${imageId}/`)).json,
        // `thumbnail_url` is the original until the thumbnails exist, and the score's queue runs beside theirs
        (i) =>
          Object.values(i.thumbnails).every((t) => t !== null) && i.ai_detection_score !== null,
      );
      expect(Object.keys(image.thumbnails)).toHaveLength(3);
      const thumb = await call(
        'GET',
        new URL(image.thumbnail_url, 'http://x').pathname +
          new URL(image.thumbnail_url, 'http://x').search,
      );
      expect([thumb.status]).toEqual([200]);
      expect((await sharp(thumb.raw).metadata()).format).toBe('webp');
    },
    limit(90_000),
  );

  it(
    'runs a job, and stores the output with its score, its measured quality and its history',
    async () => {
      const job = await runJob({
        output_format: 'jpeg',
        quality: 85,
        target_width: 120,
        quality_validation: true,
      });
      expect([job.status, job.completed_images, job.failed_images]).toEqual(['completed', 1, 0]);
      const outputs = await call('GET', `/api/v1/images/${imageId}/outputs/`);
      const out = (outputs.json.results ?? outputs.json).find((o: any) => o.job === job.id);
      expect(out.width).toBe(120);
      expect(out.ai_detection_score).toBeGreaterThanOrEqual(0);
      expect(out.quality_metrics).toBeTruthy();
      const history = await call('GET', `/api/v1/images/${imageId}/history/`);
      const ops = (history.json.results ?? history.json).map((h: any) => h.operation);
      expect(ops).toEqual(expect.arrayContaining(['resize', 'format_conversion']));
    },
    limit(120_000),
  );

  it(
    'runs every cv step in the worker',
    async () => {
      const job = await runJob({
        output_format: 'png',
        denoise_method: 'bilateral',
        denoise_strength: 30,
        dehaze: true,
        lens_vignette_correction: true,
        despeckle: true,
        remove_color_cast: true,
        deskew: true,
      });
      expect([job.status, job.failed_images], JSON.stringify(job.error_summary)).toEqual([
        'completed',
        0,
      ]);
    },
    limit(120_000),
  );

  it(
    'an API job with aspect ratio 16:9 outputs 16:9',
    async () => {
      const source = await sharp({
        create: { width: 1600, height: 1200, channels: 3, background: { r: 10, g: 120, b: 200 } },
      })
        .png()
        .toBuffer();
      const wide = await bring('wide.png', source);
      const created = await call('POST', '/api/v1/jobs/', {
        image_ids: [wide],
        output_format: 'png',
        quality: 90,
        crop_mode: 'aspect_ratio',
        crop_aspect_ratio: '16:9',
      });
      expect(created.status, JSON.stringify(created.json)).toBe(201);
      const job = await until(
        async () => (await call('GET', `/api/v1/jobs/${created.json.id}/`)).json,
        (j) => !['pending', 'running'].includes(j.status),
      );
      expect([job.status, job.failed_images], JSON.stringify(job.error_summary)).toEqual([
        'completed',
        0,
      ]);
      const outputs = await call('GET', `/api/v1/images/${wide}/outputs/`);
      const out = (outputs.json.results ?? outputs.json).find((o: any) => o.job === job.id);
      expect([out.width, out.height]).toEqual([1600, 900]);
    },
    limit(120_000),
  );

  it(
    'splits a job around the upscale step: the model child runs between two worker calls',
    async () => {
      const job = await runJob({ output_format: 'png', target_width: 40, upscale_scale: 2 });
      expect([job.status, job.failed_images], JSON.stringify(job.error_summary)).toEqual([
        'completed',
        0,
      ]);
      const outputs = await call('GET', `/api/v1/images/${imageId}/outputs/`);
      const out = (outputs.json.results ?? outputs.json).find((o: any) => o.job === job.id);
      expect(out.width).toBe(80);
      const history = await call('GET', `/api/v1/images/${imageId}/history/`);
      const row = (history.json.results ?? history.json).find(
        (h: any) => h.operation === 'upscale' && h.output_id === out.id,
      );
      expect(row.parameters).toMatchObject({
        scale: 2,
        backend: 'lanczos',
        reason_code: 'model_missing',
      });
    },
    limit(120_000),
  );
  it(
    'corrects a red pupil: red-eye removal in the bundled worker, with the model from assets/',
    async () => {
      const face = await bring(
        'face.png',
        readFileSync(path.join(root, 'fixtures/cv/face_redeye.png')),
      );
      const created = await call('POST', '/api/v1/jobs/', {
        image_ids: [face],
        output_format: 'png',
        quality: 90,
        red_eye_removal: true,
      });
      expect(created.status).toBe(201);
      const job = await until(
        async () => (await call('GET', `/api/v1/jobs/${created.json.id}/`)).json,
        (j) => !['pending', 'running'].includes(j.status),
      );
      expect([job.status, job.failed_images], JSON.stringify(job.error_summary)).toEqual([
        'completed',
        0,
      ]);
      const outputs = await call('GET', `/api/v1/images/${face}/outputs/`);
      const out = (outputs.json.results ?? outputs.json).find((o: any) => o.job === job.id);
      const url = new URL(out.file_url, 'http://x');
      const file = await call('GET', url.pathname + url.search);
      expect(file.status).toBe(200);
      const redness = async (bytes: Buffer, [x, y]: readonly number[]) => {
        const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true });
        const i = (y! * info.width + x!) * info.channels;
        return data[i]! / (data[i + 1]! + data[i + 2]! + 1e-6);
      };
      const source = readFileSync(path.join(root, 'fixtures/cv/face_redeye.png'));
      for (const pupil of [
        [232, 132],
        [265, 130],
      ]) {
        expect(await redness(source, pupil)).toBeGreaterThan(2);
        expect(await redness(file.raw, pupil)).toBeLessThan(0.6);
      }
    },
    limit(120_000),
  );
});

describe('a cancelled job', () => {
  it(
    'stays cancelled whatever the queue does next, and keeps no output',
    async () => {
      const created = await call('POST', '/api/v1/jobs/', {
        image_ids: [imageId],
        output_format: 'png',
        quality: 90,
        upscale_scale: 2,
      });
      expect(created.status).toBe(201);
      const cancelled = await call('POST', `/api/v1/jobs/${created.json.id}/cancel/`);
      expect(cancelled.json.status).toBe('cancelled');
      // the queue drains: process_batch skips it, or its image stops at the next step and keeps nothing
      await new Promise((resolve) => setTimeout(resolve, 3000));
      const after = (await call('GET', `/api/v1/jobs/${created.json.id}/`)).json;
      expect(after.status).toBe('cancelled');
      const outputs = await call('GET', `/api/v1/images/${imageId}/outputs/`);
      const mine = (outputs.json.results ?? outputs.json).filter(
        (o: any) => o.job === created.json.id,
      );
      expect(mine).toEqual([]);
    },
    limit(30_000),
  );
});

describe('the traces that need a finished image job', () => {
  it('A-T01: the jobs trace declares the SSIM 0.998 floor (libvips against the golden); the replay below compares the pixels at it', () => {
    const scenario = JSON.parse(
      readFileSync(path.join(root, 'scenarios', 'jobs.json'), 'utf8'),
    ) as {
      steps: { golden?: { id: string; tolerance?: { ssim: number }; accepted?: string } }[];
    };
    const golden = scenario.steps.find((s) => s.golden?.id === 'jobs-resize320-png')!.golden!;
    expect([golden.tolerance?.ssim, golden.accepted]).toEqual([0.998, 'A-T01']);
  });

  const factory: EngineFactory = async (options) => {
    const dataDir = options.dataDir;
    const listener = http.createServer();
    await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve));
    const bound = (listener.address() as { port: number }).port;
    const engine = await composeApp(
      {
        ...config(dataDir, bound),
        env: options.start,
        launchToken: options.launchToken,
        mainToken: options.mainToken,
        allowedOrigin: 'http://localhost:3004',
      },
      { distDir, nodeModules, modelFile: null },
    );
    listener.on('request', engine.listener);
    return {
      port: bound,
      close: async () => {
        listener.closeAllConnections();
        await new Promise((r) => listener.close(r));
        await engine.close();
      },
    };
  };
  const accepted = loadAccepted(root).accepted;

  /** What a module's harness may bring to the fuzz, over an address of the engine's own: "labels" are tags. */
  const LABELS = '/api/v1/tags/';
  const seen = { seeded: 0, after: [] as string[] };
  const sample: FuzzPart = {
    single: { labels: LABELS },
    ids: { label_id: 'labels' },
    files: [{ path: 'label.png', fixture: 'gradient.png' }],
    queries: { [LABELS]: ['label'] },
    bodies: {},
    withMain: [],
    async seed(tools) {
      if (await tools.alive('labels')) return;
      seen.seeded += 1;
      expect(tools.fixture('gradient.png').length).toBeGreaterThan(0);
      const json = { name: `label ${seen.seeded}` };
      const made = await tools.send({ method: 'POST', auth: 'org', path: LABELS, json });
      tools.pool.ids.labels = [String(made.id)];
      await tools.poll(`${LABELS}${String(made.id)}/`, (body) => body.name === json.name);
    },
    after(_tools, url) {
      seen.after.push(url);
      return Promise.resolve(false);
    },
  };

  // A short, seeded run of the report's fuzz (`make engine-conformance` sends 45 and 20 requests an operation).
  it(
    'the contract fuzz finds nothing in a short pass, started as development does and as the shell does',
    async () => {
      const parts = [...(await partHarnesses()).flatMap((p) => (p.fuzz ? [p.fuzz] : [])), sample];
      const operations = operationsOf(
        buildContract().openapi,
        Object.assign({}, ...parts.map((p) => p.bodies)),
      );
      const tally = emptyTally();
      for (const start of ['development', 'desktop'] as const) {
        const booted = await bootServer({ factory, start });
        try {
          await fuzzPass(
            { server: booted, start, operations, parts, seed: 1, runs: 3 },
            path.join(root, 'fixtures'),
            tally,
          );
        } finally {
          await booted.close();
        }
      }
      expect(tally.violations).toEqual([]);
      // every operation in every run: 3 in each pass (a path route answers only the main token: the shell's pass sends it, and the other's to the file imports)
      expect(tally.requests).toBeGreaterThanOrEqual(operations.length * 6);
      expect(operations.map(operationName).filter((name) => !tally.sent[name])).toEqual([]);
      expect(operations.map(operationName).filter((name) => !tally.reached.has(name))).toEqual([]);
      // the sample's things were made, and it was asked about what the requests changed (which of them do is the seed's)
      expect(seen.seeded).toBeGreaterThan(0);
      expect(seen.after.length).toBeGreaterThan(0);
    },
    limit(240_000),
  );

  // (the presets trace lists the system presets: `forBuild` has the ones a module offers)
  for (const name of ['jobs', 'presets', 'downloads']) {
    it(
      `${name}: every step equals the recorded response`,
      async () => {
        const trace = await forBuild(loadTrace(root, name), root);
        const booted = await bootServer({ factory, start: trace.start });
        try {
          const report = await replayTrace(
            trace,
            {
              client: booted.client(),
              root,
              origins: [booted.baseUrl, `http://localhost:${booted.port}`],
            },
            goldenSource(root),
            accepted,
          );
          expect(formatReport(report), formatReport(report)).toMatch(/: PASS/);
        } finally {
          await booted.close();
        }
      },
      limit(180_000),
    );
  }
});
