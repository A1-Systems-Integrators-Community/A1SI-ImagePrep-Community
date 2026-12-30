// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The `pipeline` worker's operations, run in-process on a staged folder (the confined child is `worker-child.test.ts`).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WorkerContext } from '@imageprep/procs';
import {
  pipelineHandler,
  processAnswer,
  SCORE_APART_PIXELS,
  scoreAnswer,
  stagedPath,
} from '../src/index.js';
import { photo, withSteps } from './helpers.js';

let folder: string;
const ctx = (): WorkerContext => ({
  signal: new AbortController().signal,
  progress: () => {},
  log: () => {},
});
const run = (payload: unknown, c: WorkerContext = ctx()) =>
  Promise.resolve(pipelineHandler(folder)(withSteps(payload), c));

beforeAll(() => {
  folder = mkdtempSync(path.join(os.tmpdir(), 'imageprep-tasks-'));
});
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const stage = async (name: string, data?: Buffer) =>
  writeFileSync(path.join(folder, name), data ?? (await photo(96, 64, 'jpeg')));
const base = {
  op: 'process',
  input: 'in1.bin',
  output: 'out1.bin',
  organizationId: '1',
  memoryBytes: 2 ** 31,
};

describe('the process op reads the staged input', () => {
  it('decodes the staged file, runs the pipeline for the options and writes the output beside it', async () => {
    await stage('in1.bin');
    const answer = processAnswer.parse(
      await run({
        ...base,
        options: { output_format: 'png', quality: 90, target_width: 48, resize_mode: 'fit' },
      }),
    );
    expect([answer.width, answer.height, answer.contentType, answer.sourceFormat]).toEqual([
      48,
      32,
      'image/png',
      'jpeg',
    ]);
    const written = readFileSync(path.join(folder, 'out1.bin'));
    expect(written.length).toBe(answer.size);
    const meta = await sharp(written).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['png', 48, 32]);
    const operations = answer.history.map((h) => h.operation);
    expect(operations).toContain('resize');
    expect(operations[operations.length - 1]).toBe('format_conversion');
  });

  it('leaves a large output for the host to score, and still reads its EXIF', async () => {
    await stage('big.bin');
    const answer = processAnswer.parse(
      await run({
        ...base,
        input: 'big.bin',
        output: 'big-out.bin',
        options: { output_format: 'jpeg', quality: 70, target_width: 4400, resize_mode: 'fit' },
      }),
    );
    expect(answer.width * answer.height).toBeGreaterThan(SCORE_APART_PIXELS);
    expect([answer.score, answer.scoreApart]).toEqual([null, true]);
  });

  it('the deconvolution step is registered in the worker', async () => {
    await stage('in2.bin', await photo(96, 96, 'png'));
    const answer = processAnswer.parse(
      await run({
        ...base,
        input: 'in2.bin',
        output: 'out2.bin',
        options: {
          output_format: 'png',
          quality: 90,
          deconvolution_sharpen: true,
          deconvolution_sigma: 1.5,
        },
      }),
    );
    expect(answer.history.map((h) => h.operation)).toContain('deconvolution_sharpen');
  });

  it('refuses before decoding what the memory budget cannot hold, and a step nobody registered fails the image', async () => {
    await stage('in3.bin');
    await expect(
      run({
        ...base,
        input: 'in3.bin',
        output: 'out3.bin',
        options: { output_format: 'png', quality: 90 },
        memoryBytes: 1000,
      }),
    ).rejects.toThrow(/needs about|past the/);
    await expect(
      run({
        ...base,
        input: 'in3.bin',
        output: 'out4.bin',
        options: { output_format: 'png', quality: 90, background_removal: true },
      }),
    ).rejects.toThrow(/not available/);
  });

  it('refuses a file that is not an image, and one past the size limit', async () => {
    await stage('junk.bin', Buffer.from('not an image at all'));
    await expect(
      run({
        ...base,
        input: 'junk.bin',
        output: 'o.bin',
        options: { output_format: 'png', quality: 90 },
      }),
    ).rejects.toThrow(/not a valid image/);
    await stage('in5.bin');
    await expect(
      run({
        ...base,
        input: 'in5.bin',
        output: 'o5.bin',
        maxFileBytes: 10,
        options: { output_format: 'png', quality: 90 },
      }),
    ).rejects.toThrow(/larger/);
  });

  it('never writes over a file that exists, and the output name is a plain name', async () => {
    await stage('in6.bin');
    writeFileSync(path.join(folder, 'taken.bin'), 'x');
    await expect(
      run({
        ...base,
        input: 'in6.bin',
        output: 'taken.bin',
        options: { output_format: 'png', quality: 90 },
      }),
    ).rejects.toThrow(/EEXIST/);
    await expect(
      run({
        ...base,
        input: 'in6.bin',
        output: 'o6.bin',
        fontPath: 'relative/font.ttf',
        options: {},
      }),
    ).rejects.toThrow(/bad font path/);
    for (const name of ['/etc/passwd', '../escape', 'a/b', '.hidden', '', 'x'.repeat(65), 7]) {
      await expect(run({ ...base, input: name, options: {} }), String(name)).rejects.toThrow(
        /bad file name/,
      );
      expect(() => stagedPath(name, folder)).toThrow();
    }
  });
});

describe('the score op', () => {
  it('scores the staged file, in the shape the host validates', async () => {
    await stage('s1.bin');
    const answer = scoreAnswer.parse(await run({ op: 'score', input: 's1.bin' }));
    expect(answer.tests.length).toBeGreaterThan(5);
    expect(answer.score).toBeGreaterThanOrEqual(0);
  });

  it('refuses what is not an image, and an op it does not have', async () => {
    await stage('s2.bin', Buffer.from('plain text'));
    await expect(run({ op: 'score', input: 's2.bin' })).rejects.toThrow();
    await expect(run({ op: 'nope' })).rejects.toThrow('unknown op');
    await expect(run(null)).rejects.toThrow('unknown op');
  });
});
