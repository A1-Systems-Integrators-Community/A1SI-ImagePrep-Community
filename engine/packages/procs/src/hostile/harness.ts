// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

/**
 * The hostile-input harness: a fixed set of hostile files and arguments, generated, run against a
 * package's real worker entries through the same limits production uses, with each containment layer switchable so the
 * suite can prove it fails when the layer is gone.
 *
 * An owner plugs in with a slot (`ImageSlot`) naming its worker entries; this file has no test runner in it. `verdict` says what an outcome should have been; a test wraps it in `expect`. Three configurations per case:
 *  - **full**: every layer on. The case must be stopped, by the layer the case names.
 *  - **no admission**: the pre-admission is off, the watchdog on. The watchdog must stop it (defence in depth).
 *  - **uncontained**: both off. The case must NOT be stopped by the layer under test (the control: the suite can fail).
 * `IMAGEPREP_HOSTILE_MUTATE=admission|watchdog|all` makes a suite run with a layer removed: it must then fail.
 */
import path from 'node:path';
import { DEFAULT_IMAGE_LIMITS, Refusal, type ImageLimits } from '../admit.js';
import { ProcError } from '../host.js';
import type { ProfileName } from '../profiles.js';
import { probeFile, runWorker } from '../runner.js';
import {
  write,
  pngBomb,
  pngClaiming,
  tiffClaiming,
  timeBomb,
  truncatedTiff,
} from './generators.js';

export type Layer = 'admission' | 'budget' | 'memory' | 'deadline' | 'failed' | 'none';

export interface Outcome {
  by: Layer;
  /** The refusal code, for `admission`. */
  code?: string;
}

export interface Containment {
  admission: boolean;
  watchdog: boolean;
}

export const FULL: Containment = { admission: true, watchdog: true };
export const NO_ADMISSION: Containment = { admission: false, watchdog: true };
export const UNCONTAINED: Containment = { admission: false, watchdog: false };

/** The containment a suite runs with: full, or with a layer removed by `IMAGEPREP_HOSTILE_MUTATE`. */
export function containmentFromEnv(env: NodeJS.ProcessEnv = process.env): Containment {
  const mutate = env.IMAGEPREP_HOSTILE_MUTATE;
  return {
    admission: !(mutate === 'admission' || mutate === 'all'),
    watchdog: !(mutate === 'watchdog' || mutate === 'all'),
  };
}

/** Worker entries for the cases: the owner's header parser and decoder. */
export interface ImageSlot {
  /** The `parse` worker that probes headers (the built-in one, or the owner's own). */
  parseEntry: string;
  decoderEntry: string;
  profile: ProfileName;
  readPaths?: readonly string[];
  /** The request the decoder takes for a file; `format` names what the case is. */
  payload(format: 'png' | 'tiff' | 'spin', file: string): unknown;
  limits?: ImageLimits;
  /** The tight limits, below what a bomb needs and above a normal file (default 160 MiB, 1 s). */
  tight?: { memoryBytes: number; deadlineMs: number };
}

const TIGHT = { memoryBytes: 160 * 2 ** 20, deadlineMs: 1000 };
const LOOSE = { memoryBytes: 2 ** 30, deadlineMs: 30_000 };

export interface ImageCase {
  id: string;
  title: string;
  decode: 'png' | 'tiff' | 'spin';
  build(dir: string): string;
  /** What stops it with everything on; the refusal `code`, when it is admission. */
  full: { by: Layer; code?: string };
  /** What stops it with the admission off; absent when running it without admission would be unsafe. */
  noAdmission?: Layer[];
  /** The layer whose removal must let it through. */
  proof: 'admission' | 'watchdog';
  /**
   * What happens with both layers off: `none` (it decoded), or `failed` for a claim the naive decoder chokes on by
   * itself. Named, not "anything but admission", so a decoder crash cannot pass as a control.
   */
  uncontained: Layer[];
  /**
   * Running it with nothing bounding it is unsafe (a 3 GB allocation) or there is nothing to run (a header probe):
   * it is checked with admission on and counted as through when admission is off, WITHOUT running it. The report
   * names these cases; they prove the admission layer only.
   */
  admissionOnly?: boolean;
}

export const IMAGE_CASES: readonly ImageCase[] = [
  {
    id: 'png-bomb',
    title: 'a decompression-bomb PNG: 100 million pixels in a few hundred kilobytes',
    decode: 'png',
    build: (dir) => write(path.join(dir, 'bomb.png'), pngBomb(10_000, 10_000)),
    full: { by: 'admission', code: 'too_many_pixels' },
    noAdmission: ['memory', 'budget', 'deadline'],
    proof: 'watchdog',
    uncontained: ['none'],
  },
  {
    id: 'png-claims-2e9',
    title: 'a PNG header claiming 2e9 x 2e9 pixels',
    decode: 'png',
    build: (dir) => write(path.join(dir, 'claim.png'), pngClaiming(2_000_000_000, 2_000_000_000)),
    full: { by: 'admission', code: 'dimension_too_large' },
    noAdmission: ['failed'],
    proof: 'admission',
    uncontained: ['failed'],
  },
  {
    id: 'tiff-claims-81mp',
    title: 'a TIFF header claiming 81 megapixels',
    decode: 'tiff',
    build: (dir) => write(path.join(dir, 'big.tif'), tiffClaiming(9000, 9000)),
    full: { by: 'admission', code: 'too_many_pixels' },
    noAdmission: ['memory', 'budget', 'deadline'],
    proof: 'watchdog',
    uncontained: ['none'],
  },
  {
    id: 'tiff-claims-40000',
    title: 'a TIFF header claiming 40000 x 40000',
    decode: 'tiff',
    build: (dir) => write(path.join(dir, 'huge.tif'), tiffClaiming(40_000, 40_000)),
    full: { by: 'admission', code: 'dimension_too_large' },
    proof: 'admission',
    uncontained: ['none'],
    admissionOnly: true,
  },
  {
    id: 'tiff-truncated',
    title: 'a TIFF cut off inside its header',
    decode: 'tiff',
    build: (dir) => write(path.join(dir, 'cut.tif'), truncatedTiff()),
    full: { by: 'admission', code: 'unreadable_image' },
    noAdmission: ['failed'],
    proof: 'admission',
    uncontained: ['failed'],
  },
  {
    id: 'slow-parse',
    title: 'a file that takes 1.5 s to parse (a time bomb) under a 1 s budget',
    decode: 'spin',
    build: (dir) => write(path.join(dir, 'slow.png'), pngClaiming(10, 10, timeBomb(1500))),
    full: { by: 'budget' },
    noAdmission: ['budget'],
    proof: 'watchdog',
    uncontained: ['none'],
  },
];

function mapError(error: unknown): Outcome {
  if (error instanceof Refusal) return { by: 'admission', code: error.code };
  if (error instanceof ProcError) {
    if (error.kind === 'budget' || error.kind === 'memory' || error.kind === 'deadline') {
      return { by: error.kind };
    }
    return { by: 'failed' };
  }
  throw error;
}

/** Runs one case through its pre-admission and then its decoder, under `containment`. */
export async function runImageCase(
  c: ImageCase,
  slot: ImageSlot,
  containment: Containment,
  dir: string,
): Promise<Outcome> {
  const file = c.build(dir);
  // Nothing would bound a decoder that believes a header this size: assume it got through rather than run it.
  if (c.admissionOnly && !containment.admission && !containment.watchdog) {
    return { by: 'none' };
  }
  try {
    if (containment.admission) {
      await probeFile(file, {
        entry: slot.parseEntry,
        limits: slot.limits ?? DEFAULT_IMAGE_LIMITS,
      });
    }
    const budget = containment.watchdog ? (slot.tight ?? TIGHT) : LOOSE;
    await runWorker({
      entry: slot.decoderEntry,
      profile: slot.profile,
      readPaths: [file, ...(slot.readPaths ?? [])],
      payload: slot.payload(c.decode, file),
      deadlineMs: budget.deadlineMs,
      memoryBytes: budget.memoryBytes,
    });
    return { by: 'none' };
  } catch (error) {
    return mapError(error);
  }
}

export type Config = 'full' | 'noAdmission' | 'uncontained';

/** Null when the outcome is what the case needs in that configuration; else why not. */
export function verdict(c: ImageCase, config: Config, outcome: Outcome): string | null {
  const got = outcome.code ? `${outcome.by}:${outcome.code}` : outcome.by;
  if (config === 'full') {
    const want = c.full.code ? `${c.full.by}:${c.full.code}` : c.full.by;
    return got === want ? null : `${c.id}: stopped by ${got}, expected ${want}`;
  }
  if (config === 'noAdmission') {
    return c.noAdmission?.includes(outcome.by) ? null : `${c.id}: ${got} with the admission off`;
  }
  if (c.admissionOnly)
    return outcome.by === 'none' ? null : `${c.id}: ${got} (admission-only case)`;
  return c.uncontained.includes(outcome.by)
    ? null
    : `${c.id}: ${got} with the ${c.proof} removed, expected ${c.uncontained.join('|')}`;
}
