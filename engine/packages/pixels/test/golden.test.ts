// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The pixel goldens: every case in engine/conformance/pixels/cases.json runs through the engine the way the task runs
// an image (decode, orientation, compose_pipeline up to the format step) and is compared with the stored golden,
// by the case's tolerance class (docs/reference/testing.md, "Conformance classes").
// A case with a loosened tolerance names an accepted.json entry that lists it.
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { compareGolden, formatGolden, type GoldenClass, type GoldenSpec } from '@imageprep/testkit';
import {
  composePipeline,
  createRng,
  decode,
  jobColourSpace,
  runPipeline,
  type Options,
  type Raster,
} from '../src/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../conformance');
const fixtures = path.join(root, 'fixtures', 'pixels');
const expectedDir = path.join(root, 'pixels', 'expected');

interface Case {
  id: string;
  fixture: string;
  options: Options;
  class: GoldenClass;
  encode?: boolean;
  /** Compare the image as seen over black: the colour under a transparent pixel is undefined. */
  visible?: boolean;
  accepted?: string;
  tolerance?: GoldenSpec['tolerance'];
}
interface Expected {
  change: Record<string, unknown> | null;
  orientation: number;
  size: [number, number];
  params: Record<string, Record<string, unknown>>;
  encoded?: { bytes: number };
}

const read = <T>(...parts: string[]): T =>
  JSON.parse(readFileSync(path.join(root, ...parts), 'utf8')) as T;
const cases = read<{ cases: Case[] }>('pixels', 'cases.json').cases;
const index = read<Record<string, Expected>>('pixels', 'expected', 'index.json');
const accepted = read<{ accepted: { id: string; golden?: string[] }[] }>('accepted.json').accepted;

const png = (r: Pick<Raster, 'width' | 'height' | 'channels' | 'data'>, visible = false) => {
  let data = Buffer.from(r.data as Uint8Array);
  if (visible && r.channels === 4) {
    data = Buffer.from(data);
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3]!;
      for (let k = 0; k < 3; k++) data[i + k] = Math.round((data[i + k]! * a) / 255);
    }
  }
  return sharp(data, { raw: { width: r.width, height: r.height, channels: r.channels } })
    .png()
    .toBuffer()
    .then((b) => new Uint8Array(b));
};

async function run(c: Case) {
  const data = readFileSync(path.join(fixtures, c.fixture));
  const decoded = await decode(new Uint8Array(data), jobColourSpace(c.options));
  const steps = composePipeline(c.options);
  const ctx = {
    seedKey: 'x',
    organizationId: 'org-1',
    sourceUpright: true,
    rng: createRng('x'),
    signal: new AbortController().signal,
    log: () => {},
  };
  const result = await runPipeline(decoded.raster, c.encode ? steps : steps.slice(0, -1), ctx);
  return { decoded, result };
}

const report = process.env['GOLDEN_REPORT'];

describe('pixel goldens against the reference output', () => {
  it('has an accepted.json entry for every loosened case', () => {
    for (const c of cases) {
      if (c.tolerance || c.visible) {
        const entry = accepted.find((a) => a.id === c.accepted);
        expect(entry?.golden, `${c.id}: accepted ${c.accepted}`).toContain(c.id);
      }
    }
    for (const a of accepted.filter((x) => x.golden)) {
      for (const id of a.golden!) expect(cases.find((c) => c.id === id)?.accepted, id).toBe(a.id);
    }
  });

  for (const c of cases) {
    it(c.id, async () => {
      const { decoded, result } = await run(c);
      const exp = index[c.id]!;
      const spec: GoldenSpec = {
        id: c.id,
        class: c.class,
        ...(c.tolerance ? { tolerance: c.tolerance, accepted: c.accepted } : {}),
      };
      const expectedPng = new Uint8Array(readFileSync(path.join(expectedDir, `${c.id}.png`)));
      const expectedSide = c.visible
        ? await sharp(expectedPng)
            .ensureAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true })
            .then((o) =>
              png({ width: o.info.width, height: o.info.height, channels: 4, data: o.data }, true),
            )
        : expectedPng;
      const actual = await png(result.raster, c.visible);
      const golden = compareGolden(spec, { bytes: expectedSide }, actual);
      if (report) {
        appendFileSync(
          report,
          JSON.stringify({ id: c.id, class: c.class, ok: golden.ok, ...golden.metrics }) + '\n',
        );
      }
      expect(golden.ok, formatGolden(golden)).toBe(true);
      expect([result.raster.width, result.raster.height]).toEqual(exp.size);
      expect(decoded.orientation).toBe(exp.orientation);
      if (exp.change) {
        for (const key of [
          'from_mode',
          'to_mode',
          'icc_from',
          'icc_to',
          'method',
          'source_bits',
          'bits',
          'icc_ignored',
        ]) {
          expect(decoded.change?.[key], `change.${key}`).toEqual(exp.change[key]);
        }
      } else {
        expect(decoded.change).toBeNull();
      }
      for (const [step, params] of Object.entries(exp.params)) {
        if (step === 'format_conversion') continue;
        const row = result.history.find((h) => h.operation === step);
        for (const key of ['enlarged', 'kept', 'scale']) {
          if (key in params) expect(row?.parameters[key], `${step}.${key}`).toEqual(params[key]);
        }
      }
      if (c.encode && result.encoded) {
        const out = await sharp(Buffer.from(result.encoded.bytes))
          .keepIccProfile()
          .ensureAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        const encodedPng = await png({
          width: out.info.width,
          height: out.info.height,
          channels: 4,
          data: out.data,
        });
        const expectedEncoded = new Uint8Array(
          readFileSync(path.join(expectedDir, `${c.id}.encoded.png`)),
        );
        const g2 = compareGolden(
          { id: `${c.id}-encoded`, class: 'V' },
          { bytes: expectedEncoded },
          encodedPng,
        );
        expect(g2.ok, formatGolden(g2)).toBe(true);
        // The size target is met or the lowest quality was used
        const target = c.options['optimize_file_size']
          ? Number(c.options['optimize_target_bytes'])
          : 0;
        const fmt = String(c.options['output_format'] ?? 'jpeg');
        if (target && fmt !== 'png') {
          expect(result.encoded.bytes.length).toBeLessThanOrEqual(target);
          const used = result.history.find((h) => h.operation === 'format_conversion')?.parameters;
          expect(used?.['met_target']).toBe(true);
        }
      }
    });
  }
});
