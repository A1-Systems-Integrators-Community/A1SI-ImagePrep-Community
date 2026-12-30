// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// The model file: Real-ESRGAN x4plus as ONNX. It is built here from xinntao's v0.1.0 checkpoint, pinned by SHA-256,
// so no new host is trusted. The
// checkpoint is fetched over HTTPS with a size, time and redirect bound and its SHA-256 checked; the ONNX bytes built
// from it are checked against their own pinned SHA-256 before they are written. The worker checks that hash again
// before it opens the file, so a file changed on disk is never loaded (it is "missing", and the step says so).
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from 'node:fs';
import path from 'node:path';
import { X4PLUS, buildRrdbnetOnnx, type RrdbnetShape } from './onnx.js';
import { readCheckpoint } from './pth.js';

export const CHECKPOINT_URL =
  'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.1.0/RealESRGAN_x4plus.pth';
export const CHECKPOINT_SHA256 = '4fa0d38905f75ac06eb49a7951b426670021be3018265fd191d2125df9d682f1';
export const CHECKPOINT_BYTES = 67_040_989;
/** What the converter builds from that checkpoint (tested: the same bytes on every OS). */
export const MODEL_SHA256 = 'da1c7a8bf991c8e306a58a73e8f868e8c150d31717464b009069cc6bbaba22de';
export const MODEL_BYTES = 66_942_912;
export const MODEL_FILE = 'realesrgan-x4plus.onnx';
/** Ten minutes for the download. */
export const DOWNLOAD_TIMEOUT_MS = 600_000;
const MAX_REDIRECTS = 5;

export class ModelError extends Error {
  constructor(
    readonly code: 'download_failed' | 'checksum_mismatch',
    message: string,
  ) {
    super(message);
    this.name = 'ModelError';
  }
}

export const sha256 = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

export interface DownloadOptions {
  url?: string;
  sha256?: string;
  /** The exact size the pinned file has; a body that grows past it is cut off. */
  bytes?: number;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/**
 * The pinned checkpoint's bytes. `download_failed` for the network (refused, timed out, not 200, too long, a
 * redirect off HTTPS); `checksum_mismatch` for bytes that are not the pinned ones.
 */
export async function downloadCheckpoint(options: DownloadOptions = {}): Promise<Uint8Array> {
  const url = options.url ?? CHECKPOINT_URL;
  const expected = options.sha256 ?? CHECKPOINT_SHA256;
  const size = options.bytes ?? CHECKPOINT_BYTES;
  const doFetch = options.fetch ?? fetch;
  const signal = AbortSignal.timeout(options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS);
  const failed = (why: string) =>
    new ModelError('download_failed', `the model download failed: ${why}`);
  if (!url.startsWith('https://')) throw failed('the address is not HTTPS');
  const body = new Uint8Array(size);
  let got = 0;
  try {
    // Redirects are followed by hand so that no request is made to a hop that is not HTTPS (a release URL
    // redirects to object storage).
    let response: Response | undefined;
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!current.startsWith('https://')) throw failed('redirected off HTTPS');
      response = await doFetch(current, { signal, redirect: 'manual' });
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => undefined);
      if (!location || hop === MAX_REDIRECTS) throw failed('too many redirects');
      current = new URL(location, current).href;
    }
    if (!response || response.status !== 200 || !response.body) {
      throw failed(`HTTP ${response?.status}`);
    }
    const declared = Number(response.headers.get('content-length') ?? size);
    if (declared > size) throw failed(`${declared} bytes, more than the pinned ${size}`);
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
      if (got + chunk.length > size) throw failed(`more than the pinned ${size} bytes`);
      body.set(chunk, got);
      got += chunk.length;
    }
  } catch (error) {
    if (error instanceof ModelError) throw error;
    throw failed(error instanceof Error ? error.message : String(error));
  }
  // A body that ends early on a clean close is a failed download, not other bytes
  if (got < size) throw failed(`the body ended after ${got} of ${size} bytes`);
  const bytes = body.subarray(0, got);
  if (sha256(bytes) !== expected) {
    throw new ModelError(
      'checksum_mismatch',
      'the downloaded checkpoint does not match its pinned SHA-256',
    );
  }
  return bytes;
}

/** The ONNX model built from the checkpoint; `checksum_mismatch` unless it is the pinned model. */
export function convertCheckpoint(
  checkpoint: Uint8Array,
  expected = MODEL_SHA256,
  shape: RrdbnetShape = X4PLUS,
): Uint8Array {
  const onnx = buildRrdbnetOnnx(readCheckpoint(checkpoint), shape);
  if (sha256(onnx) !== expected) {
    throw new ModelError(
      'checksum_mismatch',
      'the converted model does not match its pinned SHA-256',
    );
  }
  return onnx;
}

/** Whether `file` holds the pinned model: its size first (cheap), then its SHA-256. */
export function isPinnedModel(file: string, expected = MODEL_SHA256, bytes = MODEL_BYTES): boolean {
  try {
    if (statSync(file).size !== bytes) return false;
    return sha256(readFileSync(file)) === expected;
  } catch {
    return false;
  }
}

/** Write atomically: a temporary file in the same folder, flushed, then renamed over the target. */
function writeAtomic(file: string, bytes: Uint8Array): void {
  // A name no earlier run can have left behind (a crash leaves its temporary file)
  const temp = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  const fd = openSync(temp, 'wx', 0o644);
  try {
    writeSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

export interface EnsureOptions extends DownloadOptions {
  modelSha256?: string;
  modelBytes?: number;
  /** The network's size (tests use a small one). */
  shape?: RrdbnetShape;
  /** A checkpoint already on disk (`models/RealESRGAN_x4plus.pth`): used when it is the pinned one. */
  checkpointFile?: string;
}

/**
 * `<dir>/realesrgan-x4plus.onnx`, built when it is missing or not the pinned model. Returns what it did.
 */
export async function ensureModel(
  dir: string,
  options: EnsureOptions = {},
): Promise<{ file: string; status: 'present' | 'built' }> {
  const file = path.join(dir, MODEL_FILE);
  const expected = options.modelSha256 ?? MODEL_SHA256;
  if (isPinnedModel(file, expected, options.modelBytes ?? MODEL_BYTES))
    return { file, status: 'present' };
  let checkpoint: Uint8Array | null = null;
  if (options.checkpointFile) {
    try {
      const local = readFileSync(options.checkpointFile);
      if (sha256(local) === (options.sha256 ?? CHECKPOINT_SHA256)) checkpoint = local;
    } catch {
      // not there: download it
    }
  }
  checkpoint ??= await downloadCheckpoint(options);
  writeAtomic(file, convertCheckpoint(checkpoint, expected, options.shape));
  return { file, status: 'built' };
}
