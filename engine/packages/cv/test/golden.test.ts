// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The cv goldens: every case in engine/conformance/cv/cases.json runs through `pixels`' pipeline with this package's
// bodies registered, the way the task runs an image (decode, compose_pipeline up to the format step), and is compared
// with the stored golden by the case's class (V: mean 2.0, SSIM 0.98; X: equal
// samples). A loosened case names an accepted.json entry that lists it.
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compareGolden, formatGolden, type GoldenClass, type GoldenSpec } from '@imageprep/testkit';
import {
  composePipeline,
  decode,
  jobColourSpace,
  registerEyeDetector,
  registerStep,
  runPipeline,
  type Options,
  type Raster,
} from '@imageprep/pixels';
import { registerCvSteps, setNlmThreads } from '../src/index.js';
import { conformance, context, fixtureBytes } from './helpers.js';
import { limit } from '../../../test/machine.mjs';

interface Case {
  id: string;
  fixture: string;
  options: Options;
  class: GoldenClass;
  visible?: boolean;
  accepted?: string;
  tolerance?: GoldenSpec['tolerance'];
}

const read = <T>(...parts: string[]): T =>
  JSON.parse(readFileSync(path.join(conformance, ...parts), 'utf8')) as T;
const cases = read<{ cases: Case[] }>('cv', 'cases.json').cases;
const index = read<Record<string, { size: [number, number]; mode: string }>>(
  'cv',
  'expected',
  'index.json',
);
const accepted = read<{ accepted: { id: string; cvGolden?: string[] }[] }>(
  'accepted.json',
).accepted;

/** PNG bytes of a raster; `visible` compares the colour over black (under full transparency it is undefined). */
async function png(r: Pick<Raster, 'width' | 'height' | 'channels' | 'data'>, visible = false) {
  let data = Buffer.from(r.data as Uint8Array);
  if (visible && r.channels === 4) {
    data = Buffer.from(data);
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3]!;
      for (let k = 0; k < 3; k++) data[i + k] = Math.round((data[i + k]! * a) / 255);
    }
  }
  const b = await sharp(data, {
    raw: { width: r.width, height: r.height, channels: r.channels as 3 | 4 },
  })
    .png()
    .toBuffer();
  return new Uint8Array(b);
}

const report = process.env['GOLDEN_REPORT'];

// Two Vitest workers share a 4-vCPU CI runner: one NLM thread each (the bytes equal the threaded ones: nlm.test.ts)
beforeAll(() => {
  setNlmThreads(1);
  registerCvSteps(registerStep, registerEyeDetector);
});
afterAll(() => setNlmThreads(null));

describe('cv goldens against the reference output', () => {
  it('has an accepted.json entry for every loosened case, and no entry without its case', () => {
    for (const c of cases) {
      if (c.tolerance || c.accepted) {
        const entry = accepted.find((a) => a.id === c.accepted);
        expect(entry?.cvGolden, `${c.id}: accepted ${c.accepted}`).toContain(c.id);
      }
    }
    for (const a of accepted.filter((x) => x.cvGolden)) {
      for (const id of a.cvGolden!) expect(cases.find((c) => c.id === id)?.accepted, id).toBe(a.id);
    }
  });

  for (const c of cases) {
    // The NLM cases run the whole threaded pass: 0.5 s on macOS, 1.2 s on Linux and 2 s on a healthy Windows runner, but
    // 21 s on one that was starved. An explicit minute for them, the default for the rest.
    it(c.id, { timeout: c.id.includes('nlm') ? limit(60_000) : undefined }, async () => {
      const decoded = await decode(fixtureBytes(c.fixture), jobColourSpace(c.options));
      const steps = composePipeline(c.options);
      const result = await runPipeline(decoded.raster, steps.slice(0, -1), context());
      const exp = index[c.id]!;
      expect([result.raster.width, result.raster.height]).toEqual(exp.size);
      expect(result.raster.channels).toBe(exp.mode === 'RGBA' ? 4 : 3);
      const spec: GoldenSpec = {
        id: c.id,
        class: c.class,
        ...(c.tolerance ? { tolerance: c.tolerance, accepted: c.accepted } : {}),
      };
      const expectedPng = new Uint8Array(
        readFileSync(path.join(conformance, 'cv', 'expected', `${c.id}.png`)),
      );
      const expectedSide = c.visible
        ? await sharp(expectedPng)
            .ensureAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true })
            .then((o) =>
              png({ width: o.info.width, height: o.info.height, channels: 4, data: o.data }, true),
            )
        : expectedPng;
      const golden = compareGolden(
        spec,
        { bytes: expectedSide },
        await png(result.raster, c.visible),
      );
      if (report) {
        appendFileSync(
          report,
          JSON.stringify({ id: c.id, class: c.class, ok: golden.ok, ...golden.metrics }) + '\n',
        );
      }
      expect(golden.ok, formatGolden(golden)).toBe(true);
    });
  }
});
