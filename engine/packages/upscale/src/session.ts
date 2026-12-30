// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2025-2026 A1 Systems Integrators LLC
// SPDX-FileContributor: Ronald Redmer <rredmer@a1si.com>

// ONNX Runtime sessions for the model, with the machine's accelerator first: CoreML on macOS, DirectML on Windows,
// the CPU everywhere else, and always the CPU when the accelerator cannot take the model (the session does not open)
// or fails on a tile. The provider used, and why the CPU was used instead, go into the step's history.
import { INPUT_NAME, OUTPUT_NAME } from './onnx.js';
import type { TileRunner } from './tiles.js';

export type Provider = 'coreml' | 'dml' | 'cpu';

/** The accelerator this OS has, if any (`process.platform` values). */
export function acceleratorFor(platform: string): Provider | null {
  if (platform === 'darwin') return 'coreml';
  if (platform === 'win32') return 'dml';
  return null;
}

/**
 * DirectML compiles the network anew for each tile size, 4 to 17 s each on an Intel UHD 620 (driver 31.0.101.2135, the
 * first GPU it was run on), and never came back from a tile of 32 px or less on a side (36 px ran; measured 2026-12-29).
 * An edge tile of the reference's grid is that narrow in about one picture of three, and a picture has up to nine sizes. So
 * all its tiles are shown to DirectML at one size.
 */
export const needsOneSize = (provider: Provider): boolean => provider === 'dml';

/** A picture smaller than this on a side has no tile of a size DirectML can take. */
const DML_MIN_SIDE = 64;

/** The accelerator for a picture of this size: null for one that DirectML could not take, which the CPU does in seconds. */
export function acceleratorForSize(
  accelerator: Provider | null,
  width: number,
  height: number,
): Provider | null {
  return accelerator === 'dml' && Math.min(width, height) < DML_MIN_SIDE ? null : accelerator;
}

/** The slice of onnxruntime-node this package uses (a seam for tests). */
export interface OrtLike {
  InferenceSession: {
    create(model: string | Uint8Array, options: Record<string, unknown>): Promise<SessionLike>;
  };
  Tensor: new (type: 'float32', data: Float32Array, dims: readonly number[]) => unknown;
}

export interface SessionLike {
  run(
    feeds: Record<string, unknown>,
  ): Promise<Record<string, { data: unknown; dims: readonly number[] }>>;
  release(): Promise<void>;
}

export interface OpenOptions {
  /** `null`: CPU only (the setting, or a machine with no accelerator). */
  accelerator: Provider | null;
  /** Intra-op threads for the CPU provider. */
  threads: number;
  ort: OrtLike;
}

export interface ModelSession {
  run: TileRunner;
  /** The provider the next tile runs on. */
  provider(): Provider;
  /** Why the CPU runs although an accelerator was asked for; null otherwise. */
  fallbackReason(): string | null;
  release(): Promise<void>;
}

function sessionOptions(provider: Provider, threads: number): Record<string, unknown> {
  const base = {
    graphOptimizationLevel: 'all',
    intraOpNumThreads: threads,
    interOpNumThreads: 1,
    // Warnings (CoreML's partition notes) go nowhere: stderr is the worker's diagnostics, not a log.
    logSeverityLevel: 3,
  };
  if (provider === 'cpu') return { ...base, executionProviders: ['cpu'] };
  if (provider === 'dml') {
    // DirectML needs these two (onnxruntime's DirectML documentation).
    return {
      ...base,
      executionProviders: ['dml', 'cpu'],
      enableMemPattern: false,
      executionMode: 'sequential',
    };
  }
  return { ...base, executionProviders: ['coreml', 'cpu'] };
}

const describe = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).split('\n')[0]!.slice(0, 200);

/**
 * Open the model (a path or its bytes) on the accelerator, falling back to the CPU when that session does not open.
 * A tile that fails on the accelerator is run again on a new CPU session, which every later tile uses.
 * A failure of the CPU session itself is thrown (the caller's `model_failed`).
 */
export async function openModel(
  model: string | Uint8Array,
  options: OpenOptions,
): Promise<ModelSession> {
  const { ort, threads } = options;
  let provider: Provider = options.accelerator ?? 'cpu';
  let reason: string | null = null;
  let session: SessionLike;
  if (provider === 'cpu') {
    session = await ort.InferenceSession.create(model, sessionOptions('cpu', threads));
  } else {
    try {
      session = await ort.InferenceSession.create(model, sessionOptions(provider, threads));
    } catch (error) {
      reason = `${provider} did not open the model: ${describe(error)}`;
      provider = 'cpu';
      session = await ort.InferenceSession.create(model, sessionOptions('cpu', threads));
    }
  }

  const runOn = async (s: SessionLike, data: Float32Array, h: number, w: number) => {
    const result = await s.run({ [INPUT_NAME]: new ort.Tensor('float32', data, [1, 3, h, w]) });
    const out = result[OUTPUT_NAME];
    if (!out || !(out.data instanceof Float32Array))
      throw new Error('the model gave no float32 output');
    return out.data;
  };

  return {
    run: async (data, h, w) => {
      if (provider === 'cpu') return runOn(session, data, h, w);
      try {
        return await runOn(session, data, h, w);
      } catch (error) {
        reason = `${provider} failed on a tile: ${describe(error)}`;
        provider = 'cpu';
        const old = session;
        session = await ort.InferenceSession.create(model, sessionOptions('cpu', threads));
        await old.release().catch(() => undefined);
        return runOn(session, data, h, w);
      }
    },
    provider: () => provider,
    fallbackReason: () => reason,
    release: () => session.release(),
  };
}
