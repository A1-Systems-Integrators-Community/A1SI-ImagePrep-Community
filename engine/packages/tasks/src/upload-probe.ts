// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The host's side of the upload's parse (`upload-parse.ts`): `library-api`'s `UploadProbe` over a `parse` worker. The
// app's process reads nothing of the file. A worker's answer is an untrusted blob, validated here.
import { z } from 'zod';
import type { RunIn } from '@imageprep/contract';
import {
  ImageSafetyError,
  ProbeRefusal,
  type Limits,
  type UploadProbe,
} from '@imageprep/library-api';
import { ProcError } from '@imageprep/procs';
import { UPLOAD_NAME } from './upload-parse.js';

/** `UPLOAD_PARSE_SECONDS`: the worker's budget for one file, counted from the worker's `ready` (the host's kill is 2 s
 *  past it). */
export const UPLOAD_PARSE_MS = 5000;
/** How long the worker may take to start (a cold disk, a virus scanner): not part of the file's budget. */
export const UPLOAD_PARSE_START_MS = 20_000;
/** The worker's memory cap: the whole file (50 MiB at most), a PNG's 64 MiB of inflated text, Node itself. */
export const UPLOAD_PARSE_MEMORY = 512 * 1024 ** 2;
/** What the worker needs beside the file itself. */
export const UPLOAD_PARSE_HEADROOM = 256 * 1024 ** 2;

const PROBE_CODES = ['invalid_image', 'decompression_bomb'] as const;
const SAFETY_CODES = [
  'exif_too_large',
  'dimension_too_large',
  'too_many_pixels',
  'invalid_dimensions',
  'refused_before_decoding',
] as const;

const storedValue = z.union([z.string().max(4096), z.number(), z.array(z.number()).max(64)]);
const side = z.number().int().positive().max(0xffff_ffff);

export const uploadAnswer = z.union([
  z
    .object({
      ok: z.literal(true),
      width: side,
      height: side,
      exif: z.record(z.string().max(100), storedValue).optional(),
    })
    .strict(),
  z.object({ ok: z.literal(false), kind: z.literal('probe'), code: z.enum(PROBE_CODES) }).strict(),
  z
    .object({
      ok: z.literal(false),
      kind: z.literal('safety'),
      code: z.enum(SAFETY_CODES),
      detail: z.string().max(500),
    })
    .strict(),
]);

export interface UploadProbeOptions {
  budgetMs?: number;
  startTimeoutMs?: number;
  memoryBytes?: number;
  log?: (line: string) => void;
}

/**
 * The probe in a worker, **one file at a time** (as `parse_isolation`'s lock; a waiting request is not charged). A
 * worker past its budget is `parse_budget`; one that dies, floods or answers nonsense is `parse_failed`, and so is a
 * worker that could not be run at all (or did not start in time): nothing here ever reads the file in this process
 * instead. A disk too full to stage the file is `insufficient_space`, not the file's fault.
 */
export function workerProbe(runIn: RunIn, options: UploadProbeOptions = {}): UploadProbe {
  const budgetMs = options.budgetMs ?? UPLOAD_PARSE_MS;
  let tail: Promise<unknown> = Promise.resolve();

  const failed = (error: unknown): ImageSafetyError => {
    if (error instanceof ProcError && (error.kind === 'budget' || error.kind === 'deadline')) {
      return new ImageSafetyError(
        'parse_budget',
        `The image took longer than ${budgetMs / 1000} s to read and was refused; it may be malformed.`,
      );
    }
    // the failure's kind, the errno or the class only: a message could carry something of the file or a path
    const errno = (error as NodeJS.ErrnoException).code;
    const what =
      error instanceof ProcError
        ? error.kind
        : typeof errno === 'string' && /^E[A-Z]+$/.test(errno)
          ? errno
          : (error as Error).name;
    options.log?.(`The upload's parse failed (${what}); refused`);
    if (what === 'ENOSPC' || what === 'EDQUOT') {
      return new ImageSafetyError('insufficient_space', 'There is not enough free space.');
    }
    return new ImageSafetyError('parse_failed', 'The image could not be read and was refused.');
  };

  async function run(op: 'upload' | 'header', data: Buffer, limits: Limits) {
    const turn = tail.then(async () => {
      try {
        const raw = await runIn(
          'parse',
          { op, maxPixels: limits.maxPixels, maxDimension: limits.maxDimension },
          {
            inputs: [{ name: UPLOAD_NAME, data }],
            deadlineMs: budgetMs,
            startTimeoutMs: options.startTimeoutMs ?? UPLOAD_PARSE_START_MS,
            // a bundle's large TIFF output is staged whole: the cap grows with the file
            memoryBytes: Math.max(
              options.memoryBytes ?? UPLOAD_PARSE_MEMORY,
              data.length + UPLOAD_PARSE_HEADROOM,
            ),
          },
        );
        return uploadAnswer.parse(raw);
      } catch (error) {
        throw failed(error);
      }
    });
    tail = turn.catch(() => undefined);
    const answer = await turn;
    if (answer.ok) return answer;
    if (answer.kind === 'probe') throw new ProbeRefusal(answer.code);
    throw new ImageSafetyError(answer.code, answer.detail);
  }

  return {
    async parse(data, limits) {
      const { width, height, exif } = await run('upload', data, limits);
      return { width, height, exif: exif ?? {} };
    },
    async headerSize(data, limits) {
      const { width, height } = await run('header', data, limits);
      return { width, height };
    },
  };
}
