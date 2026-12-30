// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What the host will not take from a worker, and what it will not ask of the machine: an output
// file is measured before it is read, the admission estimate uses the task's real worker cap, and the sync scorer runs
// one worker at a time.
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HttpError, type RunIn, type RunLimits, type TaskRunIn } from '@imageprep/contract';
import { DEFAULT_LIMITS, outputCapBytes as importCapBytes } from '@imageprep/library-api';
import { getLimits, setLimits } from '@imageprep/pixels';
import {
  MAX_OUTPUT_BYTES,
  MAX_WAITING_SCORES,
  outputCapBytes,
  processInWorker,
  workerScoring,
} from '../src/index.js';
import { pipelineHandler } from '../src/index.js';
import { photo } from './helpers.js';

let scratch: string;
const original = { ...getLimits() };
beforeAll(() => {
  scratch = mkdtempSync(path.join(os.tmpdir(), 'imageprep-tasks-limits-'));
});
afterAll(() => {
  setLimits(original);
  rmSync(scratch, { recursive: true, force: true });
});

const answer = (size: number) => ({
  width: 1,
  height: 1,
  contentType: 'image/png',
  size,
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
});

/** A `runIn` whose "worker" wrote `output.bin` of `size` bytes and answers that it did. */
const writes =
  (size: number, seen?: RunLimits[]): TaskRunIn =>
  async (_kind, _payload, limits) => {
    seen?.push(limits as RunLimits);
    const file = path.join(scratch, `out-${size}.bin`);
    writeFileSync(file, '');
    truncateSync(file, size);
    await limits?.collect?.(() => file);
    return answer(size) as never;
  };

describe('the output file is measured before it is read', () => {
  it('derives its cap from the pixel limit, under a fixed bound', () => {
    expect(outputCapBytes()).toBe(50_000_000 * 8 + 1024 ** 2);
    // the bundle import takes back what a job may write
    expect(importCapBytes(DEFAULT_LIMITS)).toBe(outputCapBytes());
    expect(importCapBytes({ ...DEFAULT_LIMITS, maxPixels: 1e12 })).toBe(MAX_OUTPUT_BYTES);
    expect(MAX_OUTPUT_BYTES).toBe(1024 ** 3);
    setLimits({ maxPixels: 1_000_000_000 });
    expect(outputCapBytes()).toBe(MAX_OUTPUT_BYTES);
    setLimits(original);
  });

  it('refuses a file past the cap without reading it, and takes one at the cap', async () => {
    setLimits({ maxPixels: 1000 });
    const cap = outputCapBytes();
    const ctx = (size: number) => ({ runIn: writes(size), memoryBytes: 2 ** 30 });
    const request = { source: 'x', options: {}, steps: [], organizationId: '1' };
    await expect(processInWorker(ctx(cap + 1), request)).rejects.toThrow(/over its limit/);
    // a file of the cap's size is read (a sparse 1 MiB of zeros), and then must equal what the worker said
    const ok = await processInWorker(ctx(cap), request);
    expect(ok.output.length).toBe(cap);
    setLimits(original);
  });

  it('refuses an output that is not a plain file', async () => {
    const folder = path.join(scratch, 'a-folder');
    const runIn: TaskRunIn = async (_k, _p, limits) => {
      await limits?.collect?.(() => scratch);
      return answer(1) as never;
    };
    void folder;
    await expect(
      processInWorker(
        { runIn, memoryBytes: 2 ** 30 },
        { source: 'x', options: {}, steps: [], organizationId: '1' },
      ),
    ).rejects.toThrow(/over its limit/);
  });
});

describe('the admission estimate uses the real worker cap', () => {
  it('hands the task cap to the worker as its budget and to admission, never more than the task has', async () => {
    const seen: RunLimits[] = [];
    const payloads: { memoryBytes: number }[] = [];
    const runIn: TaskRunIn = async (_kind, payload, limits) => {
      payloads.push(payload as { memoryBytes: number });
      seen.push(limits as RunLimits);
      throw new Error('stop here');
    };
    const request = { source: 'x', options: {}, steps: [], organizationId: '1' };
    await expect(processInWorker({ runIn, memoryBytes: 300 * 2 ** 20 }, request)).rejects.toThrow(
      'stop here',
    );
    await expect(
      processInWorker(
        { runIn, memoryBytes: 300 * 2 ** 20 },
        { ...request, memoryBytes: 100 * 2 ** 20 },
      ),
    ).rejects.toThrow('stop here');
    await expect(
      processInWorker(
        { runIn, memoryBytes: 300 * 2 ** 20 },
        { ...request, memoryBytes: 9 * 2 ** 30 },
      ),
    ).rejects.toThrow('stop here');
    expect(payloads.map((p) => p.memoryBytes)).toEqual([
      300 * 2 ** 20,
      100 * 2 ** 20,
      300 * 2 ** 20,
    ]);
    expect(seen.map((l) => l.memoryBytes)).toEqual(payloads.map((p) => p.memoryBytes));
  });

  it('refuses a job planned above the cap before it decodes anything', async () => {
    const folder = mkdtempSync(path.join(scratch, 'job-'));
    writeFileSync(path.join(folder, 'input.bin'), await photo(4000, 3000, 'jpeg'));
    // the worker's handler, in this process, with the budget `processInWorker` hands it
    const handler = pipelineHandler(folder);
    const runIn: TaskRunIn = async (_k, payload) =>
      handler(payload, {
        signal: new AbortController().signal,
        progress: () => {},
        log: () => {},
      }) as never;
    await expect(
      processInWorker(
        { runIn, memoryBytes: 64 * 2 ** 20 },
        {
          source: 'x',
          options: { output_format: 'png', quality: 90 },
          steps: ['format_conversion'],
          organizationId: '1',
        },
      ),
    ).rejects.toThrow(/needs about .* past the 64 MiB a worker may use/);
  });
});

describe('the sync scorer runs one worker at a time', () => {
  const score = { score: 0.5, tests: [] };

  it('A-J08: serializes the workers, and refuses a request past the waiting limit with a 429', async () => {
    let live = 0;
    let most = 0;
    const release: (() => void)[] = [];
    const runIn: RunIn = async () => {
      live += 1;
      most = Math.max(most, live);
      await new Promise<void>((resolve) => release.push(resolve));
      live -= 1;
      return score as never;
    };
    const port = workerScoring(runIn, { maxWaiting: 2 });
    const calls = [1, 2, 3].map(() => port.score(Buffer.from('x')));
    // one running and two waiting: the next is refused at once
    const busy = await port.score(Buffer.from('x')).catch((e: unknown) => e);
    expect(busy).toBeInstanceOf(HttpError);
    expect([(busy as HttpError).status, (busy as HttpError).detail]).toEqual([
      429,
      'Scoring is busy. Try again in a moment.',
    ]);
    for (let i = 0; i < 3; i++) {
      while (release.length === 0) await new Promise((r) => setTimeout(r, 5));
      release.shift()!();
      await calls[i];
    }
    expect(most).toBe(1);
    // the slots are free again
    const after = port.score(Buffer.from('x'));
    while (release.length === 0) await new Promise((r) => setTimeout(r, 5));
    release.shift()!();
    expect(await after).toEqual(score);
    expect(MAX_WAITING_SCORES).toBe(8);
  });

  it('a failed score does not block the next, and the limits default to 60 s and 2 GiB', async () => {
    const seen: RunLimits[] = [];
    let n = 0;
    const runIn: RunIn = async (_k, _p, limits) => {
      seen.push(limits);
      n += 1;
      if (n === 1) throw new Error('the worker died');
      return score as never;
    };
    const port = workerScoring(runIn);
    await expect(port.score(Buffer.from('x'))).rejects.toThrow('died');
    expect(await port.score(Buffer.from('x'))).toEqual(score);
    expect([seen[0]!.deadlineMs, seen[0]!.memoryBytes]).toEqual([60_000, 2 * 1024 ** 3]);
  });
});
