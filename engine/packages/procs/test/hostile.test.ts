// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The hostile-input suite against this package's own reference workers: the built-in parse worker and a naive
 * decoder. With `IMAGEPREP_HOSTILE_MUTATE=admission|watchdog|all` the
 * first two blocks run with that layer removed and MUST fail; the third block is the same proof inside every run.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { makeWorkDir, removeWorkDir } from '../src/index.js';
import * as hostile from '../src/hostile/index.js';
import { bundles, removeBundles, type Bundles } from './bundle.js';
import { limit } from '../../../test/machine.mjs';

let files: Bundles;
let image: hostile.ImageSlot;
beforeAll(async () => {
  files = await bundles();
  image = {
    parseEntry: files.parse,
    decoderEntry: files.decoder,
    profile: 'parse',
    payload: (format, file) => ({ op: format, path: file }),
  };
});
afterAll(removeBundles);

const env = hostile.containmentFromEnv();

async function inFolder<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = makeWorkDir();
  try {
    return await fn(dir);
  } finally {
    removeWorkDir(dir);
  }
}

describe('hostile images: stopped by the layer each needs', () => {
  it.each(hostile.IMAGE_CASES.map((c) => [c.id, c] as const))('%s', async (_id, c) => {
    const outcome = await inFolder((dir) => hostile.runImageCase(c, image, env, dir));
    expect(hostile.verdict(c, 'full', outcome)).toBeNull();
  });
});

describe('defense in depth: with the admission off the watchdog still stops them', () => {
  const noAdmission = { ...hostile.NO_ADMISSION, watchdog: env.watchdog };
  it.each(hostile.IMAGE_CASES.filter((c) => c.noAdmission).map((c) => [c.id, c] as const))(
    '%s',
    async (_id, c) => {
      const outcome = await inFolder((dir) => hostile.runImageCase(c, image, noAdmission, dir));
      expect(hostile.verdict(c, 'noAdmission', outcome)).toBeNull();
    },
  );
});

describe('controls: with the layer removed the same cases get through (the suite can fail)', () => {
  it.each(hostile.IMAGE_CASES.map((c) => [c.id, c] as const))('%s', async (_id, c) => {
    const outcome = await inFolder((dir) =>
      hostile.runImageCase(c, image, hostile.UNCONTAINED, dir),
    );
    // the outcome must be the one the case names for "both layers off" (`none`, or a decoder that chokes by itself)
    expect(hostile.verdict(c, 'uncontained', outcome)).toBeNull();
    expect(outcome.by).not.toBe('admission');
  });

  it('names the cases that prove the admission layer only (not run without it)', () => {
    expect(hostile.IMAGE_CASES.filter((c) => c.admissionOnly).map((c) => c.id)).toEqual([
      'tiff-claims-40000',
    ]);
  });

  it('the env switch removes the layer it names', () => {
    expect(hostile.containmentFromEnv({})).toEqual(hostile.FULL);
    expect(hostile.containmentFromEnv({ IMAGEPREP_HOSTILE_MUTATE: 'admission' })).toEqual({
      ...hostile.FULL,
      admission: false,
    });
    expect(hostile.containmentFromEnv({ IMAGEPREP_HOSTILE_MUTATE: 'watchdog' }).watchdog).toBe(
      false,
    );
    expect(hostile.containmentFromEnv({ IMAGEPREP_HOSTILE_MUTATE: 'all' })).toEqual(
      hostile.UNCONTAINED,
    );
  });
});

describe('meta: the suite fails when a layer is removed (automated IMAGEPREP_HOSTILE_MUTATE runs)', () => {
  const vitest = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../../node_modules/vitest/vitest.mjs',
  );
  const engine = path.resolve(path.dirname(vitest), '../..');

  // `-t` is a regex over the FULL name ("<describe> <it>"). Anchored to the block's own describe, so it can never match
  // this block's tests (whose names mention the blocks): unanchored, each nested run started two more, without end.
  it.each([
    ['admission', '^hostile images', 'png-claims-2e9'],
    ['watchdog', '^hostile images', 'slow-parse'],
  ])(
    'with %s removed, the block %s fails on %s',
    (layer, block, caseId) => {
      // A run that is itself a mutation run never starts another: a hard failure, not a skip.
      if (process.env.IMAGEPREP_HOSTILE_MUTATE) {
        throw new Error('a mutation run reached the meta block: the -t pattern is wrong');
      }
      const out = mkdtempSync(path.join(os.tmpdir(), 'imageprep-meta-'));
      const report = path.join(out, 'report.json');
      try {
        const run = spawnSync(
          process.execPath,
          [
            vitest,
            'run',
            'packages/procs/test/hostile.test.ts',
            '-t',
            block,
            '--maxWorkers=1',
            '--reporter=json',
            `--outputFile=${report}`,
          ],
          {
            cwd: engine,
            env: { ...process.env, IMAGEPREP_HOSTILE_MUTATE: layer },
            encoding: 'utf8',
            timeout: limit(100_000),
            killSignal: 'SIGKILL',
          },
        );
        expect(run.status).not.toBe(0);
        // The report, not the console: the case must be a FAILED test of that block (a crash or a timeout of the
        // nested run, or the id merely printed, does not count).
        const parsed = JSON.parse(readFileSync(report, 'utf8')) as {
          testResults: {
            assertionResults: { title: string; status: string; ancestorTitles: string[] }[];
          }[];
        };
        const results = parsed.testResults.flatMap((file) => file.assertionResults);
        const failed = results.filter((r) => r.status === 'failed').map((r) => r.title);
        expect(failed).toContain(caseId);
        // only the anchored block ran: this meta block is in the report (filtered tests are listed) but never ran
        const ranMeta = results.filter(
          (r) =>
            r.ancestorTitles.some((t) => t.startsWith('meta:')) &&
            (r.status === 'passed' || r.status === 'failed'),
        );
        expect(ranMeta).toEqual([]);
      } finally {
        rmSync(out, { recursive: true, force: true });
      }
    },
    limit(110_000),
  );
});
