// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// Golden comparison: the stored golden against the engine's output, by tolerance class (docs/reference/testing.md,
// "Conformance classes"). Each check says what it compared; a comparison that compared nothing is an error, not a pass.
import {
  decodeImage,
  compareRasters,
  diffRaster,
  encodePng,
  sniffFormat,
  type Metrics,
} from './image.js';
import { diffJson, removePaths, type Json } from './json.js';
import { readMetadata } from './metadata.js';

export type GoldenClass = 'X' | 'P' | 'V' | 'S' | 'R';

export interface Limits {
  meanAbs: number;
  maxAbs: number;
  ssim: number;
}

/**
 * X exact samples; P pixel-close; V visual; S statistical (JSON numbers within 0.05; pixels as V); R random (no pixel
 * comparison: the size, the format and the metadata only; determinism is the engine's own test).
 */
export const CLASS_LIMITS: Record<Exclude<GoldenClass, 'R'>, Limits> = {
  X: { meanAbs: 0, maxAbs: 0, ssim: 1 },
  P: { meanAbs: 0.5, maxAbs: 3, ssim: 0.999 },
  V: { meanAbs: 2.0, maxAbs: 255, ssim: 0.98 },
  S: { meanAbs: 2.0, maxAbs: 255, ssim: 0.98 },
};
export const SCORE_TOLERANCE = 0.05;

export interface GoldenSpec {
  id: string;
  class: GoldenClass;
  /** Also require identical bytes: for files the engine does not re-encode (an original's download, an ICC file). */
  exactBytes?: boolean;
  /** Also require equal format, size, ICC profile and EXIF tags. */
  metadata?: boolean;
  /** EXIF keys (`IFD0.0x0131`) left out of the metadata check. */
  metadataIgnore?: string[];
  /** The golden is a JSON document (compared structurally; class S allows numbers within 0.05). */
  json?: boolean;
  /** For a JSON golden: paths left out. */
  ignore?: string[];
  /** A loosened limit. Only valid with `accepted`, the id of an entry of `engine/conformance/accepted.json`. */
  tolerance?: Partial<Limits>;
  accepted?: string;
}

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

export interface GoldenResult {
  id: string;
  class: GoldenClass;
  ok: boolean;
  checks: Check[];
  metrics?: Metrics;
  /** A PNG of the amplified difference, when the pixels differ. */
  diffImage?: Uint8Array;
}

export interface GoldenSide {
  bytes: Uint8Array;
  /** A lossless PNG decode of `bytes`, for a format the kit cannot decode (WebP, AVIF, TIFF). */
  ref?: Uint8Array;
}

export function limitsFor(spec: GoldenSpec): Limits | null {
  if (spec.class === 'R') return null;
  if (spec.tolerance && !spec.accepted) {
    throw new Error(
      `golden ${spec.id}: a tolerance override needs an accepted.json entry (accepted: "<id>")`,
    );
  }
  return { ...CLASS_LIMITS[spec.class], ...spec.tolerance };
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && Buffer.compare(a, b) === 0;

export function compareGolden(
  spec: GoldenSpec,
  expected: GoldenSide,
  actual: Uint8Array,
): GoldenResult {
  const limits = limitsFor(spec);
  const checks: Check[] = [];
  const result: GoldenResult = { id: spec.id, class: spec.class, ok: false, checks };
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

  if (spec.json) {
    const parse = (b: Uint8Array) =>
      removePaths(JSON.parse(Buffer.from(b).toString('utf8')) as Json, spec.ignore ?? []);
    const diffs = diffJson(parse(expected.bytes), parse(actual), {
      numberTolerance: spec.class === 'S' ? SCORE_TOLERANCE : 0,
    });
    add(
      'json',
      diffs.length === 0,
      diffs.length === 0
        ? 'equal'
        : diffs
            .map((d) => `${d.path}: ${JSON.stringify(d.expected)} -> ${JSON.stringify(d.actual)}`)
            .join('; '),
    );
  } else {
    // Class X is exact samples; exact bytes only where asked (encoders differ between engines).
    if (spec.exactBytes) {
      add(
        'bytes',
        same(expected.bytes, actual),
        `${expected.bytes.length} against ${actual.length} bytes`,
      );
    }
    const eFormat = sniffFormat(expected.bytes);
    const aFormat = sniffFormat(actual);
    add('format', eFormat === aFormat, `${eFormat} against ${aFormat}`);
    if (eFormat !== 'unknown') {
      comparePixels(spec, expected, actual, limits, checks, result);
    } else if (!spec.exactBytes) {
      add('bytes', same(expected.bytes, actual), 'not an image: compared as bytes');
    }
    if (spec.metadata) {
      const ignore = new Set(spec.metadataIgnore ?? []);
      const strip = (b: Uint8Array) => {
        const m = readMetadata(b);
        if (m.exif) for (const key of Object.keys(m.exif)) if (ignore.has(key)) delete m.exif[key];
        return m as unknown as Json;
      };
      const diffs = diffJson(strip(expected.bytes), strip(actual));
      add(
        'metadata',
        diffs.length === 0,
        diffs.length === 0
          ? 'format, size, ICC and EXIF equal'
          : diffs
              .map((d) => `${d.path}: ${JSON.stringify(d.expected)} -> ${JSON.stringify(d.actual)}`)
              .join('; '),
      );
    }
  }
  if (checks.length === 0) throw new Error(`golden ${spec.id}: nothing was compared`);
  result.ok = checks.every((c) => c.ok);
  return result;
}

function comparePixels(
  spec: GoldenSpec,
  expected: GoldenSide,
  actual: Uint8Array,
  limits: Limits | null,
  checks: Check[],
  result: GoldenResult,
): void {
  let a;
  let e;
  try {
    e = decodeImage(expected.ref ?? expected.bytes);
    a = decodeImage(actual);
  } catch (error) {
    checks.push({ name: 'decode', ok: false, detail: (error as Error).message });
    return;
  }
  const sizeOk = e.width === a.width && e.height === a.height;
  checks.push({
    name: 'size',
    ok: sizeOk,
    detail: `${e.width}x${e.height} against ${a.width}x${a.height}`,
  });
  if (!sizeOk || !limits) return;
  const m = compareRasters(e, a);
  result.metrics = m;
  const ok = m.meanAbs <= limits.meanAbs && m.maxAbs <= limits.maxAbs && m.ssim >= limits.ssim;
  checks.push({
    name: 'pixels',
    ok,
    detail:
      `class ${spec.class}: mean ${m.meanAbs.toFixed(4)} (max ${limits.meanAbs}), peak ${m.maxAbs} (max ${limits.maxAbs}), ` +
      `SSIM ${m.ssim.toFixed(5)} (min ${limits.ssim}), ${m.differingPixels} pixels differ`,
  });
  if (m.differingPixels > 0) result.diffImage = encodePng(diffRaster(e, a));
}

export function formatGolden(r: GoldenResult): string {
  return [
    `golden ${r.id} (class ${r.class}): ${r.ok ? 'ok' : 'FAILED'}`,
    ...r.checks.map((c) => `  ${c.ok ? 'ok  ' : 'FAIL'} ${c.name}: ${c.detail}`),
  ].join('\n');
}
