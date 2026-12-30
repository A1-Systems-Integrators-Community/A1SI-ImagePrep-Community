// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// "Reproducibility claims are tested across processes, with a stable hash" (the processing rules): the seeded streams
// and a seeded step's bytes are the same in a fresh Node process as in this one.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { afterAll, describe, expect, it } from 'vitest';
import { createRng, filmGrain } from '../src/index.js';
import { solid } from './helpers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const work = path.join(here, '.xp');
afterAll(() => rmSync(work, { recursive: true, force: true }));

const digest = async (): Promise<{ stream: number[]; grain: string }> => {
  const rng = createRng('image-sha-256');
  const stream = [rng.next(), rng.normal(1), rng.int(0, 1000)];
  const out = await filmGrain(
    solid(32, 24, [90, 120, 150]),
    createRng('image-sha-256'),
    40,
    2,
    true,
  );
  return {
    stream,
    grain: createHash('sha256')
      .update(out.data as Uint8Array)
      .digest('hex'),
  };
};

describe('seeding across processes', () => {
  it('gives a fresh process the same stream and the same seeded bytes', async () => {
    mkdirSync(work, { recursive: true });
    const entry = path.join(work, 'entry.ts');
    writeFileSync(
      entry,
      `import { createHash } from 'node:crypto';
import { createRng, filmGrain, makeRaster } from '${path.join(here, '../src/index.ts').replace(/\\/g, '/')}';
const rng = createRng('image-sha-256');
const stream = [rng.next(), rng.normal(1), rng.int(0, 1000)];
const r = makeRaster(32, 24, 3);
const d = r.data as Uint8Array;
for (let i = 0; i < 32 * 24; i++) { d[i * 3] = 90; d[i * 3 + 1] = 120; d[i * 3 + 2] = 150; }
const out = await filmGrain(r, createRng('image-sha-256'), 40, 2, true);
console.log(JSON.stringify({ stream, grain: createHash('sha256').update(out.data as Uint8Array).digest('hex') }));
`,
    );
    const outfile = path.join(work, 'entry.mjs');
    buildSync({
      entryPoints: [entry],
      outfile,
      bundle: true,
      platform: 'node',
      format: 'esm',
      external: ['sharp'],
      logLevel: 'silent',
    });
    // The bundle sits inside the package, so `sharp` resolves from the workspace's node_modules
    const child = JSON.parse(
      execFileSync(process.execPath, [outfile], {
        encoding: 'utf8',
        env: { PATH: process.env['PATH'] ?? '' },
      }),
    ) as { stream: number[]; grain: string };
    const here_ = await digest();
    expect(child.stream).toEqual(here_.stream);
    expect(child.grain).toBe(here_.grain);
  });
});
