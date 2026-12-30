// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The upload's parse: the probe's ops and refusals, and the host's side of the worker,
// the real bundled entry in a confined child and a misbehaving one for the budget and the death.
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RunIn } from '@imageprep/contract';
import { EXIF_MAX_BYTES } from '@imageprep/exif';
import { DEFAULT_LIMITS, ProbeRefusal } from '@imageprep/library-api';
import { createRunIn, ProcError } from '@imageprep/procs';
import { buildUploadWorker, jpegWithExif, pngWithExif } from '@imageprep/testkit';
import {
  uploadAnswer,
  uploadParseHandler,
  UPLOAD_NAME,
  UPLOAD_PARSE_HEADROOM,
  workerProbe,
} from '../src/index.js';
import { photo } from './helpers.js';
import { limit } from '../../../test/machine.mjs';

let dir: string;
let real: RunIn;
let misbehaving: RunIn;
let late: RunIn;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'imageprep-upload-parse-'));
  await buildUploadWorker(dir, {
    upload: 'packages/tasks/src/worker/upload.ts',
    misbehaving: 'packages/tasks/test/fixtures/misbehaving-upload.ts',
    late: 'packages/tasks/test/fixtures/late-upload.ts',
  });
  const runIn = (entry: string) =>
    createRunIn({
      entries: { parse: path.join(dir, `${entry}.mjs`) },
      tempRoot: path.join(dir, 'tmp'),
    });
  real = runIn('upload');
  misbehaving = runIn('misbehaving');
  late = runIn('late');
}, limit(60_000));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const folders = () =>
  readdirSync(path.join(dir, 'tmp')).filter((n) => n.startsWith('imageprep-worker-'));

/** `runIn` for the handler in this process, on a folder holding the staged bytes (what the child does). */
const inProcess: RunIn = async (_kind, payload, limits) => {
  const folder = mkdtempSync(path.join(dir, 'in-'));
  try {
    for (const input of limits.inputs ?? [])
      writeFileSync(path.join(folder, input.name), input.data!);
    return (await uploadParseHandler(folder)(payload, {
      signal: new AbortController().signal,
      progress: () => {},
      log: () => {},
    })) as never;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

/** An EXIF block whose Make is `TestCam`. */
const MAKE_BLOCK = Buffer.from(
  'RXhpZgAATU0AKgAAAAgAAQEPAAIAAAAIAAAAGgAAAABUZXN0Q2FtAA==',
  'base64',
);
const withExif = async () => jpegWithExif(await photo(40, 30, 'jpeg'), MAKE_BLOCK);
const bigExif = async () => {
  const block = Buffer.concat([
    Buffer.from('Exif\0\0II*\0\x08\0\0\0\0\0\0\0\0\0', 'latin1'),
    Buffer.alloc(EXIF_MAX_BYTES),
  ]);
  return pngWithExif(await photo(40, 30, 'png'), block);
};

describe.each([
  ['the handler', () => inProcess],
  ['the bundled worker in a confined child', () => real],
])('the upload parse: %s', (_name, runIn) => {
  it('answers the size and the stored EXIF, and the header alone', async () => {
    const probe = workerProbe(runIn());
    const data = await withExif();
    expect(await probe.parse(data, DEFAULT_LIMITS)).toEqual({
      width: 40,
      height: 30,
      exif: { Make: 'TestCam' },
    });
    expect(await probe.headerSize(data, DEFAULT_LIMITS)).toEqual({ width: 40, height: 30 });
  });

  it('keeps every refusal and its text', async () => {
    const probe = workerProbe(runIn());
    const png = await photo(40, 30, 'png');
    await expect(
      probe.parse(Buffer.from('\xff\xd8\xffjunk', 'latin1'), DEFAULT_LIMITS),
    ).rejects.toEqual(new ProbeRefusal('invalid_image'));
    await expect(probe.parse(png, { ...DEFAULT_LIMITS, maxPixels: 500 })).rejects.toEqual(
      new ProbeRefusal('decompression_bomb'),
    );
    await expect(probe.parse(png, { ...DEFAULT_LIMITS, maxDimension: 30 })).rejects.toMatchObject({
      code: 'dimension_too_large',
      detail: 'Image dimensions 40x30 exceed the maximum allowed dimension of 30px.',
    });
    await expect(probe.parse(png, { ...DEFAULT_LIMITS, maxPixels: 1000 })).rejects.toMatchObject({
      code: 'too_many_pixels',
    });
    await expect(probe.parse(await bigExif(), DEFAULT_LIMITS)).rejects.toMatchObject({
      code: 'exif_too_large',
    });
    await expect(
      probe.headerSize(png, { ...DEFAULT_LIMITS, maxPixels: 1000 }),
    ).rejects.toMatchObject({ code: 'refused_before_decoding' });
  });
});

describe('a worker that is slow to start', () => {
  // 800 ms of budget and the host's 2 s of grace both end before this worker is up, 3 s after its spawn
  it(
    'still parses: the budget starts when the worker is ready',
    async () => {
      const probe = workerProbe(late, { budgetMs: 800 });
      const png = await photo(40, 30, 'png');
      expect(await probe.headerSize(png, DEFAULT_LIMITS)).toEqual({ width: 40, height: 30 });
      expect(folders()).toEqual([]);
    },
    limit(30_000),
  );

  it('is parse_failed, not the file\u2019s budget, past the start-up limit', async () => {
    const lines: string[] = [];
    const probe = workerProbe(late, { startTimeoutMs: 500, log: (line) => lines.push(line) });
    await expect(probe.headerSize(Buffer.from('x'), DEFAULT_LIMITS)).rejects.toMatchObject({
      code: 'parse_failed',
    });
    expect(lines).toEqual(["The upload's parse failed (startup); refused"]);
    expect(folders()).toEqual([]);
  });
});

describe('a worker that does not answer', () => {
  const file = (marker: string) => Buffer.from(marker);

  it('is parse_budget when it is past its budget, and its folder is gone', async () => {
    const probe = workerProbe(misbehaving, { budgetMs: 500 });
    await expect(probe.parse(file('HOSTILE-HANG'), DEFAULT_LIMITS)).rejects.toMatchObject({
      name: 'ImageSafetyError',
      code: 'parse_budget',
      detail: 'The image took longer than 0.5 s to read and was refused; it may be malformed.',
    });
    expect(folders()).toEqual([]);
  });

  it.each(['HOSTILE-DIE', 'HOSTILE-THROW', 'a wrong answer'])(
    'is parse_failed when it dies, throws or answers nonsense (%s), and logs no message of it',
    async (marker) => {
      const lines: string[] = [];
      const probe = workerProbe(misbehaving, { log: (line) => lines.push(line) });
      await expect(probe.headerSize(file(marker), DEFAULT_LIMITS)).rejects.toMatchObject({
        name: 'ImageSafetyError',
        code: 'parse_failed',
        detail: 'The image could not be read and was refused.',
      });
      expect(lines).toHaveLength(1);
      expect(lines.join()).not.toContain('secret-path');
      expect(folders()).toEqual([]);
    },
  );

  it('parses one file at a time, and the next is read after a failure', async () => {
    let running = 0;
    let most = 0;
    const runIn: RunIn = async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setImmediate(resolve));
      running -= 1;
      throw new ProcError('crashed', 'gone');
    };
    const probe = workerProbe(runIn);
    const results = await Promise.allSettled(
      [1, 2, 3].map(() => probe.parse(file('x'), DEFAULT_LIMITS)),
    );
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected', 'rejected']);
    expect(most).toBe(1);
  });

  it('maps the host deadline to parse_budget and a worker that cannot run to parse_failed', async () => {
    const throwing = (error: Error): RunIn => {
      return async () => {
        throw error;
      };
    };
    const parse = (error: Error) => workerProbe(throwing(error)).parse(file('x'), DEFAULT_LIMITS);
    await expect(parse(new ProcError('deadline', 'd'))).rejects.toMatchObject({
      code: 'parse_budget',
    });
    for (const error of [
      new ProcError('memory', 'm'),
      new ProcError('protocol', 'p'),
      new Error('no worker is registered for kind parse'),
    ]) {
      await expect(parse(error)).rejects.toMatchObject({ code: 'parse_failed' });
    }
  });

  it.each(['ENOSPC', 'EDQUOT'])(
    'is insufficient_space when the disk is full while the file is staged (%s)',
    async (errno) => {
      const lines: string[] = [];
      const full: RunIn = async () => {
        throw Object.assign(new Error(`${errno}: write /secret-path`), { code: errno });
      };
      const probe = workerProbe(full, { log: (line) => lines.push(line) });
      await expect(probe.parse(file('x'), DEFAULT_LIMITS)).rejects.toMatchObject({
        code: 'insufficient_space',
        detail: 'There is not enough free space.',
      });
      expect(lines).toEqual([`The upload's parse failed (${errno}); refused`]);
    },
  );

  it('raises the worker’s memory with a file too large for the usual cap', async () => {
    const seen: number[] = [];
    const runIn: RunIn = async (_kind, _payload, limits) => {
      seen.push(limits!.memoryBytes!);
      return { ok: true, width: 1, height: 1 } as never;
    };
    const probe = workerProbe(runIn, { memoryBytes: UPLOAD_PARSE_HEADROOM + 10 });
    await probe.headerSize(Buffer.alloc(5), DEFAULT_LIMITS);
    await probe.headerSize(Buffer.alloc(50), DEFAULT_LIMITS);
    expect(seen).toEqual([UPLOAD_PARSE_HEADROOM + 10, UPLOAD_PARSE_HEADROOM + 50]);
  });

  it('takes no code the probe does not have, whatever the worker says', () => {
    expect(
      uploadAnswer.safeParse({ ok: false, kind: 'safety', code: 'launch_refused', detail: '' })
        .success,
    ).toBe(false);
    expect(UPLOAD_NAME).toBe('upload.bin');
  });
});
