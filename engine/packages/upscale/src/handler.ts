// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// What the `upscale` worker does with one request (the entry `worker/upscale.ts` serves it). Bytes come and go as files
// in the worker's own folder; the model is read once, its SHA-256 checked on those very bytes, and the session opened
// from them, so a file swapped on disk between the check and the load cannot be the one that runs.
//
//   upscale: input raster file -> x4 network in tiles (progress `{done, total}` per tile, cancel between tiles)
//            -> Lanczos down to x2 or x3 -> the alpha channel resampled and put back -> output raster file.
//            Lanczos instead of the model only with a reason (`model_missing`, `input_too_large` decided by the host,
//            `model_failed`), never after a cancel.
//   calibrate: one warm-up tile, then `EXPERIMENT_TILES` timed interior tiles (148 px, padded) of mid gray.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  kernelFor,
  makeRaster,
  resample,
  splitAlpha,
  joinAlpha,
  upscaleResample,
  type Raster,
} from '@imageprep/pixels';
import { EXPERIMENT_TILES, REASONS, type ReasonCode } from './estimate.js';
import { sha256 } from './model.js';
import {
  needsOneSize,
  openModel,
  type ModelSession,
  type OrtLike,
  type Provider,
} from './session.js';
import { MODEL_SCALE, TILE, TILE_PAD, upscaleTiles } from './tiles.js';

export interface ModelRef {
  file: string;
  sha256: string;
}

export interface UpscaleRequest {
  op: 'upscale';
  folder: string;
  input: string;
  output: string;
  width: number;
  height: number;
  channels: 3 | 4;
  scale: 2 | 3 | 4;
  /** Null: Lanczos, for `reason_code` (the host's plan). */
  model: ModelRef | null;
  reason_code?: ReasonCode;
  reason?: string;
  accelerator: Provider | null;
  threads: number;
}

export interface CalibrateRequest {
  op: 'calibrate';
  model: ModelRef;
  accelerator: Provider | null;
  threads: number;
}

export interface UpscaleReply {
  width: number;
  height: number;
  channels: 3 | 4;
  backend: 'realesrgan' | 'lanczos';
  reason_code?: ReasonCode;
  reason?: string;
  /** Set when the model could not be used at all (missing, mismatched, unloadable): the host stops planning it. */
  model_unusable?: boolean;
  tiles?: number;
  seconds_per_tile?: number | null;
  provider?: Provider;
  provider_fallback?: string;
}

export type CalibrateReply =
  | { status: 'success'; seconds_per_tile: number; provider: Provider }
  | { status: 'skipped'; reason: string };

export interface HandlerContext {
  signal: AbortSignal;
  progress(value: unknown): void;
}

export interface HandlerDeps {
  /** onnxruntime-node, loaded only when a request needs it. */
  loadOrt: () => Promise<OrtLike>;
  now?: () => number;
}

const int = (v: unknown, lo: number, hi: number): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi)
    throw new Error('bad request');
  return v;
};
const str = (v: unknown): string => {
  if (typeof v !== 'string' || !v) throw new Error('bad request');
  return v;
};
const name = (v: unknown): string => {
  const s = str(v);
  if (!/^[A-Za-z0-9_.-]+$/.test(s) || s.startsWith('.')) throw new Error('bad request');
  return s;
};
const provider = (v: unknown): Provider | null => {
  if (v === null) return null;
  if (v === 'coreml' || v === 'dml' || v === 'cpu') return v;
  throw new Error('bad request');
};
const modelRef = (v: unknown): ModelRef => {
  const m = v as Record<string, unknown>;
  if (typeof m !== 'object' || m === null) throw new Error('bad request');
  const hash = str(m['sha256']);
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('bad request');
  return { file: str(m['file']), sha256: hash };
};

/** The request, checked field by field (the host made it, but nothing here trusts shape). */
export function parseRequest(payload: unknown): UpscaleRequest | CalibrateRequest {
  const p = payload as Record<string, unknown>;
  if (typeof p !== 'object' || p === null) throw new Error('bad request');
  if (p['op'] === 'calibrate') {
    return {
      op: 'calibrate',
      model: modelRef(p['model']),
      accelerator: provider(p['accelerator']),
      threads: int(p['threads'], 1, 256),
    };
  }
  if (p['op'] !== 'upscale') throw new Error('bad request');
  const model = p['model'] === null ? null : modelRef(p['model']);
  const codes: readonly unknown[] = ['model_missing', 'input_too_large', 'model_failed'];
  if (model === null && !codes.includes(p['reason_code'])) throw new Error('bad request');
  return {
    op: 'upscale',
    folder: str(p['folder']),
    input: name(p['input']),
    output: name(p['output']),
    width: int(p['width'], 1, 1 << 20),
    height: int(p['height'], 1, 1 << 20),
    channels: int(p['channels'], 3, 4) as 3 | 4,
    scale: int(p['scale'], 2, 4) as 2 | 3 | 4,
    model,
    ...(model === null
      ? { reason_code: p['reason_code'] as ReasonCode, reason: str(p['reason']) }
      : {}),
    accelerator: provider(p['accelerator']),
    threads: int(p['threads'], 1, 256),
  };
}

type Opened = { session: ModelSession } | { unusable: string };

/** Read the model once, check its hash on those bytes, and open a session from them. */
async function open(
  ref: ModelRef,
  accelerator: Provider | null,
  threads: number,
  deps: HandlerDeps,
): Promise<Opened> {
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(ref.file);
  } catch {
    return { unusable: REASONS.model_missing };
  }
  if (sha256(bytes) !== ref.sha256) return { unusable: REASONS.model_mismatch };
  try {
    return { session: await openModel(bytes, { accelerator, threads, ort: await deps.loadOrt() }) };
  } catch {
    return { unusable: REASONS.model_unloadable };
  }
}

const isAbort = (error: unknown, signal: AbortSignal) =>
  signal.aborted || (error instanceof Error && error.name === 'AbortError');

export function createHandler(deps: HandlerDeps) {
  return async (payload: unknown, ctx: HandlerContext): Promise<UpscaleReply | CalibrateReply> => {
    const request = parseRequest(payload);
    if (request.op === 'calibrate') return calibrate(request, ctx, deps);
    return upscale(request, ctx, deps);
  };
}

async function calibrate(
  request: CalibrateRequest,
  ctx: HandlerContext,
  deps: HandlerDeps,
): Promise<CalibrateReply> {
  const opened = await open(request.model, request.accelerator, request.threads, deps);
  if ('unusable' in opened) return { status: 'skipped', reason: opened.unusable };
  const { session } = opened;
  // By the clock: a run holds this thread, which `awake` takes for a sleep; a real one falls into one of the tiles
  const now = deps.now ?? (() => performance.now());
  try {
    const side = TILE + 2 * TILE_PAD;
    const tile = new Float32Array(3 * side * side).fill(0.5);
    await session.run(tile, side, side); // warm-up
    let least = Infinity;
    for (let i = 0; i < EXPERIMENT_TILES; i++) {
      ctx.signal.throwIfAborted();
      const began = now();
      await session.run(tile, side, side);
      least = Math.min(least, now() - began);
    }
    const seconds = least / 1000;
    return {
      status: 'success',
      seconds_per_tile: Math.round(seconds * 1000) / 1000,
      provider: session.provider(),
    };
  } finally {
    await session.release().catch(() => undefined);
  }
}

async function upscale(
  request: UpscaleRequest,
  ctx: HandlerContext,
  deps: HandlerDeps,
): Promise<UpscaleReply> {
  const { width, height, channels, scale } = request;
  const input = readFileSync(path.join(request.folder, request.input));
  if (input.length !== width * height * channels)
    throw new Error('the input file is not the raster it claims');
  const source = makeRaster(
    width,
    height,
    channels,
    'srgb',
    new Uint8Array(input.buffer, input.byteOffset, input.length),
  );
  const write = (r: Raster) =>
    writeFileSync(path.join(request.folder, request.output), r.data as Uint8Array);

  const lanczos = async (
    code: ReasonCode,
    reason: string,
    unusable = false,
  ): Promise<UpscaleReply> => {
    write(await upscaleResample(source, scale));
    return {
      width: width * scale,
      height: height * scale,
      channels,
      backend: 'lanczos',
      reason_code: code,
      reason,
      ...(unusable ? { model_unusable: true } : {}),
    };
  };

  if (request.model === null) return lanczos(request.reason_code!, request.reason!);
  const opened = await open(request.model, request.accelerator, request.threads, deps);
  if ('unusable' in opened) return lanczos('model_missing', opened.unusable, true);
  const { session } = opened;

  let result;
  try {
    result = await upscaleTiles(input, width, height, channels, session.run, {
      signal: ctx.signal,
      onTile: (done, total) => ctx.progress({ done, total }),
      now: deps.now,
      oneSize: needsOneSize(session.provider()),
    });
  } catch (error) {
    if (isAbort(error, ctx.signal))
      throw Object.assign(new Error('cancelled'), { code: 'cancelled' });
    return lanczos('model_failed', REASONS.model_failed);
  } finally {
    await session.release().catch(() => undefined);
  }

  let out = makeRaster(width * MODEL_SCALE, height * MODEL_SCALE, 3, 'srgb', result.rgb);
  if (scale !== MODEL_SCALE)
    out = await resample(out, width * scale, height * scale, kernelFor('lanczos'));
  if (channels === 4) {
    // The alpha channel is not the network's: it is resampled from the source and put back (`putalpha`).
    const { alpha } = splitAlpha(await upscaleResample(source, scale));
    out = joinAlpha(out, alpha);
  }
  write(out);
  const fallback = session.fallbackReason();
  return {
    width: out.width,
    height: out.height,
    channels,
    backend: 'realesrgan',
    tiles: result.tiles,
    seconds_per_tile: result.secondsPerTile,
    provider: session.provider(),
    ...(fallback ? { provider_fallback: fallback } : {}),
  };
}
