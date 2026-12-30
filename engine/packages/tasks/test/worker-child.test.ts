// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The `pipeline` worker as the app runs it: a bundled entry in a real confined child (`createRunIn`: Node's permission
// flags, a cleared environment, the engine's fontconfig), reading its staged input and nothing else.
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RunIn, TaskRunIn } from '@imageprep/contract';
import { fontconfigXml } from '@imageprep/pixels';
import { createRunIn, ProcError } from '@imageprep/procs';
import { INPUT_NAME, processInWorker, scoreInWorker, workerScoring } from '../src/index.js';
import { photo } from './helpers.js';
import { limit } from '../../../test/machine.mjs';

const engineRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const nodeModules = path.join(engineRoot, 'node_modules');
const fontPath = path.join(engineRoot, 'packages/pixels/assets/DejaVuSans.ttf');
let bundleDir: string;
let scratch: string;
let runIn: RunIn;

/** `ctx.runIn` as a task sees it: the limits default to something a test can live with. */
const taskRunIn: TaskRunIn = (kind, payload, limits) =>
  runIn(kind, payload, { deadlineMs: limit(60_000), memoryBytes: 4 * 1024 ** 3, ...limits });

/** The task's context as `processInWorker` uses it. */
const taskCtx = { runIn: taskRunIn, memoryBytes: 4 * 1024 ** 3 };

beforeAll(async () => {
  // inside node_modules so the bundle finds `sharp` the way the packaged `dist/` finds its natives
  bundleDir = path.join(nodeModules, '.cache', `imageprep-tasks-test-${process.pid}`);
  await build({
    entryPoints: {
      pipeline: path.join(engineRoot, 'packages/tasks/test/fixtures/pipeline-entry.ts'),
    },
    outdir: bundleDir,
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
  scratch = mkdtempSync(path.join(os.tmpdir(), 'imageprep-tasks-child-'));
  runIn = createRunIn({
    entries: { pipeline: path.join(bundleDir, 'pipeline.mjs') },
    tempRoot: path.join(scratch, 'tmp'),
    readPaths: { pipeline: [nodeModules, path.dirname(fontPath)] },
    fontconfigXml,
  });
});
afterAll(() => {
  rmSync(bundleDir, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

const library = async (name: string, data: Buffer): Promise<string> => {
  const file = path.join(scratch, name);
  writeFileSync(file, data);
  return file;
};
const folders = () =>
  existsSync(path.join(scratch, 'tmp'))
    ? readdirSync(path.join(scratch, 'tmp')).filter((n) => n.startsWith('imageprep-worker-'))
    : [];

describe('the pipeline worker in a confined child', () => {
  it(
    'reads the staged copy of the input, processes it and the host collects the output; the folder is gone',
    async () => {
      const source = await library('a.jpg', await photo(120, 80, 'jpeg'));
      const { answer, output } = await processInWorker(taskCtx, {
        source,
        options: { output_format: 'webp', quality: 80, target_width: 60, resize_mode: 'fit' },
        steps: ['resize', 'format_conversion'],
        organizationId: '1',
        memoryBytes: 2 * 1024 ** 3,
      });
      expect([answer.width, answer.height, answer.contentType]).toEqual([60, 40, 'image/webp']);
      const meta = await sharp(output).metadata();
      expect([meta.format, meta.width]).toEqual(['webp', 60]);
      expect(folders()).toEqual([]);
    },
    limit(60_000),
  );

  it(
    'draws a text watermark: the spawner gave the worker the engine fontconfig',
    async () => {
      const source = await library('b.png', await photo(200, 120, 'png'));
      const { answer } = await processInWorker(taskCtx, {
        source,
        options: {
          output_format: 'png',
          quality: 90,
          watermark_text: 'Hello',
          watermark_opacity: 0.5,
          watermark_position: 'center',
        },
        steps: ['text_watermark', 'format_conversion'],
        organizationId: '1',
        memoryBytes: 2 * 1024 ** 3,
        fontPath,
      });
      expect(answer.history.map((h) => h.operation)).toContain('text_watermark');
    },
    limit(60_000),
  );

  it(
    'never reads a library path: the worker is given names in its own folder, and a path in the payload is refused',
    async () => {
      const source = await library('c.jpg', await photo());
      await expect(taskRunIn('pipeline', { op: 'score', input: source }, {})).rejects.toMatchObject(
        {
          kind: 'failed',
        },
      );
      await expect(
        taskRunIn('pipeline', { op: 'score', input: 'missing.bin' }, {}),
      ).rejects.toBeInstanceOf(ProcError);
    },
    limit(60_000),
  );

  it(
    'refuses a source that is a link, and a source over its limit',
    async () => {
      const real = await library('d.jpg', await photo());
      const link = path.join(scratch, 'd-link.jpg');
      symlinkSync(real, link);
      const request = {
        options: { output_format: 'png', quality: 90 },
        steps: ['format_conversion'],
        organizationId: '1',
        memoryBytes: 2 * 1024 ** 3,
      };
      await expect(processInWorker(taskCtx, { ...request, source: link })).rejects.toThrow();
      await expect(
        processInWorker(taskCtx, { ...request, source: real, maxFileBytes: 100 }),
      ).rejects.toThrow(/larger/);
      expect(folders()).toEqual([]);
    },
    limit(60_000),
  );

  it(
    'scores the bytes it is given, for a task and for the sync score route',
    async () => {
      const data = await photo(160, 120, 'jpeg');
      const viaTask = await scoreInWorker(taskRunIn, data);
      const port = workerScoring(runIn, { deadlineMs: limit(60_000), memoryBytes: 2 * 1024 ** 3 });
      const viaRoute = await port.score(data);
      expect(port.engineName).toMatch(/^heuristic/);
      expect(viaRoute.score).toBe(viaTask.score);
      expect(viaRoute.tests).toHaveLength(viaTask.tests.length);
      await expect(port.score(Buffer.from('not an image'))).rejects.toBeInstanceOf(ProcError);
      expect(INPUT_NAME).toBe('input.bin');
    },
    limit(60_000),
  );

  it('a worker that answers with something the host does not expect is refused', async () => {
    const lying = (async () => ({ score: 7, tests: [] })) as unknown as TaskRunIn;
    await expect(scoreInWorker(lying, Buffer.from('x'))).rejects.toThrow();
    const noOutput = (async () => ({
      width: 1,
      height: 1,
      contentType: 'image/png',
      size: 10,
      qualityUsed: null,
      change: null,
      orientation: 1,
      recordOrientation: false,
      sourceFormat: 'png',
      history: [],
      decodeRow: null,
      score: null,
      exif: {},
      qualityMetrics: null,
      skip: [],
      seedKey: 'a'.repeat(64),
      raster: null,
      original: null,
    })) as unknown as TaskRunIn;
    await expect(
      processInWorker(
        { runIn: noOutput, memoryBytes: 2 ** 30 },
        { source: 'x', options: {}, steps: [], organizationId: '1' },
      ),
    ).rejects.toThrow(/did not write/);
  });
});
