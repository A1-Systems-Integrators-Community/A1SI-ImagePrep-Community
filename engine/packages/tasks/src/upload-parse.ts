// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The upload's parse in a `parse` worker: the header's size, the EXIF block's
// cap, a PNG's chunk CRCs, the dimension limits and the bounded EXIF read run in a child with no addon, no child
// process and no read grant beyond its own folder, killed at its budget. The staged bytes are the whole input.
//
// A refusal is a value, not an error: the worker's error path carries no detail a route could answer with.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { uploadExif } from '@imageprep/exif';
import {
  DEFAULT_LIMITS,
  headerProbeWith,
  ImageSafetyError,
  ProbeRefusal,
  type Limits,
} from '@imageprep/library-api';
import { parseHandler, type ParseOp, type WorkerHandler } from '@imageprep/procs';

/** The staged upload's name in the worker's folder: fixed, so a payload names no path. */
export const UPLOAD_NAME = 'upload.bin';

export type UploadAnswer =
  | { ok: true; width: number; height: number; exif?: Record<string, unknown> }
  | { ok: false; kind: 'probe' | 'safety'; code: string; detail?: string };

const probe = headerProbeWith(uploadExif);

async function answer(run: () => Promise<Omit<UploadAnswer & { ok: true }, 'ok'>>) {
  try {
    return { ok: true, ...(await run()) } satisfies UploadAnswer;
  } catch (error) {
    if (error instanceof ImageSafetyError) {
      return {
        ok: false,
        kind: 'safety',
        code: error.code,
        detail: error.detail,
      } satisfies UploadAnswer;
    }
    // Anything else the file made the parser throw is a file that is not an image.
    const code = error instanceof ProbeRefusal ? error.code : 'invalid_image';
    return { ok: false, kind: 'probe', code } satisfies UploadAnswer;
  }
}

function limitsOf(payload: Record<string, unknown>): Limits {
  const { maxPixels, maxDimension } = payload;
  if (!Number.isSafeInteger(maxPixels) || !Number.isSafeInteger(maxDimension)) {
    throw new Error('the parse needs its limits');
  }
  return {
    ...DEFAULT_LIMITS,
    maxPixels: maxPixels as number,
    maxDimension: maxDimension as number,
  };
}

/** The two ops of the upload parse worker; `folder` is its working folder (a test runs them in this process). */
export function uploadParseOps(folder: string = process.cwd()): Record<string, ParseOp> {
  const staged = () => readFileSync(path.join(folder, UPLOAD_NAME));
  return {
    upload: (payload) => {
      const limits = limitsOf(payload);
      return answer(() => probe.parse(staged(), limits));
    },
    header: (payload) => {
      const limits = limitsOf(payload);
      return answer(() => probe.headerSize(staged(), limits));
    },
  };
}

export const uploadParseHandler = (folder?: string): WorkerHandler =>
  parseHandler(uploadParseOps(folder));
